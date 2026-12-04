#!/usr/bin/env python3
import json
from pathlib import Path
import shlex
import subprocess
import sys
import time
import tempfile

root = Path(__file__).resolve().parent
run = Path(sys.argv[1]).resolve()
runtime = sys.argv[2]
cwd = run / "cwd"
cwd.mkdir(parents=True, exist_ok=True, mode=0o700)
private = tempfile.TemporaryDirectory(prefix="cube-chat-", dir="/tmp")
sock = Path(private.name) / "pty.sock"
target = "trial:0.0"
tmux = ["tmux", "-S", str(sock), "-f", "/dev/null"]
turn1 = "Reply only CHATOK."
turn2 = "Count from 1 to 500."
meta = {}

def command(*args, check=True):
    return subprocess.run(tmux + list(args), capture_output=True, text=True, timeout=5, check=check)

def capture():
    result = command("capture-pane", "-p", "-t", target, check=False)
    return result.stdout if result.returncode == 0 else ""

def poll(predicate, seconds):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        screen = capture()
        if predicate(screen):
            return screen
        if (run / "cli-exit.txt").exists():
            raise RuntimeError("cli_exited_early")
        time.sleep(0.04)
    raise RuntimeError("screen_timeout")

def has_line(screen, text):
    return any(line.strip() == text for line in screen.splitlines())

def footer(screen, state):
    return any(line.strip().startswith(runtime + " · ") and " · " + state in line for line in screen.splitlines())

def type_turn(text):
    command("send-keys", "-t", target, "-l", text)
    subprocess.run(["node", str(root / "budget.mjs"), runtime, "cube-chat"], check=True, timeout=5)
    command("send-keys", "-t", target, "Enter")

def sample():
    allowed = {"You", "Assistant", "CHATOK", "Interrupted", turn1, turn2}
    return [line.strip() for line in capture().splitlines() if line.strip() in allowed]

started = False
try:
    if sock.exists():
        raise RuntimeError("private_socket_already_exists")
    cli = root / "../../packages/cube-chat/src/cli.ts"
    launch = shlex.join(["env", "CUBE_HIST_PATH=" + str(run / "hist.sqlite"),
                          "node", str(cli), "--runtime", runtime, "--cwd", str(cwd)])
    launch += " 2>/dev/null; printf '%s\\n' \"$?\" > " + shlex.quote(str(run / "cli-exit.txt"))
    command("new-session", "-d", "-s", "trial", "-x", "106", "-y", "31", "-c", str(cwd), launch)
    started = True
    poll(lambda screen: footer(screen, "idle"), 50)
    meta["openedIdle"] = True
    t1 = time.monotonic()
    type_turn(turn1)
    poll(lambda screen: has_line(screen, turn1) and has_line(screen, "CHATOK") and footer(screen, "idle"), 75)
    meta["firstMs"] = round((time.monotonic() - t1) * 1000)
    meta["firstScreen"] = sample()
    t2 = time.monotonic()
    type_turn(turn2)
    poll(lambda screen: has_line(screen, turn2) and footer(screen, "working"), 20)
    meta["secondWorking"] = True
    time.sleep(0.25)
    command("send-keys", "-t", target, "Escape")
    meta["escapeSent"] = True
    poll(lambda screen: has_line(screen, "Interrupted") and footer(screen, "idle"), 25)
    meta["secondMs"] = round((time.monotonic() - t2) * 1000)
    meta["secondScreen"] = sample()
    meta["finalIdle"] = True
except (RuntimeError, subprocess.SubprocessError) as error:
    known = {"cli_exited_early", "screen_timeout", "private_socket_already_exists"}
    meta["error"] = str(error) if str(error) in known else type(error).__name__
    if started:
        meta["lastScreen"] = sample()
finally:
    if started and not (run / "cli-exit.txt").exists():
        command("send-keys", "-t", target, "C-c", check=False)
        until = time.monotonic() + 12
        while time.monotonic() < until and not (run / "cli-exit.txt").exists():
            time.sleep(0.1)
    if started:
        command("kill-server", check=False)
    if (run / "cli-exit.txt").exists():
        meta["cliExit"] = int((run / "cli-exit.txt").read_text().strip())
    (run / "display.json").write_text(json.dumps(meta, indent=2) + "\n")
    print(json.dumps(meta))
