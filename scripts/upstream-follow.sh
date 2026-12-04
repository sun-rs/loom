#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
if [[ "${1:-}" != --test-only ]]; then
  orca_checkout=${ORCA_UPSTREAM:-/Users/sun/Code/exp-relay/orca-upstream}
  printf 'OAR latest: '
  npm view @botiverse/oar version

  git -C "$orca_checkout" fetch
  orca_tip=$(git -C "$orca_checkout" rev-parse --verify 'origin/main^{commit}')
  printf 'Orca tip: %s\n' "$orca_tip"

  # Compare only retained, tracked copies. Keep the count used in the metadata
  # on stdout and send the comparison report to stderr.
  retained_pty_copies=$(python3 - "$orca_checkout" "$orca_tip" "${ORCA_BASE:-}" <<'PY'
import json
import re
import subprocess
import sys
from collections import defaultdict
from functools import cache
from pathlib import Path

orca, tip, base_override = sys.argv[1:]
source_header = re.compile(r'(?m)^\s*(?://|\*)\s*(?:Orca [a-f0-9]{7,40}|Source):\s+(src/\S+)')
pty_packages = {'pty-holder', 'pty-holder-protocol', 'pty-holder-write', 'pty-holder-mirror'}
retained_pty_copies = {}

@cache
def blobs(revision):
    entries = subprocess.check_output(
        ['git', '-C', orca, 'ls-tree', '-r', '-z', revision], text=True
    )
    tree = {}
    for entry in entries.rstrip('\0').split('\0'):
        metadata, name = entry.split('\t', 1)
        tree[name] = metadata.split()[2]
    return tree

for provenance in sorted(Path('packages').glob('*/PROVENANCE.md')):
    package = provenance.parent
    if package.name == 'cube-chat':
        continue  # Its vendored Pi release is pinned independently of Orca.
    document = provenance.read_text()
    orca_pin = re.search(r'(?i)\borca\b[^\n。]*?\b([a-f0-9]{40})\b', document)
    if orca_pin is None:
        continue
    base = base_override or orca_pin[1]
    before, after = blobs(base), blobs(tip)
    upstream_paths = before.keys() | after.keys()
    tracked = subprocess.check_output(['git', 'ls-files', '-z', '--', str(package)], text=True)
    retained = {Path(filename) for filename in tracked.split('\0') if filename and Path(filename).is_file()}
    sources = {}
    files_by_name = defaultdict(list)
    for local in retained:
        relative = local.relative_to(package)
        files_by_name[local.name].append(local)
        if local.name in ('LICENSE', 'ORCA-LICENSE'):
            sources[local] = 'LICENSE'
            continue
        if relative.parts[0] in ('upstream', 'vendor'):
            source = str(Path(*relative.parts[1:]))
            if source in upstream_paths:
                sources[local] = source
        if local not in sources and local.suffix in ('.ts', '.tsx', '.js', '.cjs', '.mjs', '.rs', '.sh'):
            with local.open(errors='replace') as file:
                header = source_header.search(file.read(4096))
            if header:
                sources[local] = header[1]

    for line in document.splitlines():
        if not line.startswith('| '):
            continue
        columns = line.split('|')[1:-1]
        if len(columns) < 3:
            continue
        local_name, status, source = columns[:3]
        if '删除' in status or '整文件删除' in line:
            continue
        source = source.strip().split(' · ', 1)[0].strip('\x60')
        if source not in upstream_paths:
            continue
        local_name = local_name.strip().strip('\x60')
        local = package / local_name
        if local in retained:
            sources[local] = source
        elif local.parent == package and len(files_by_name[local_name]) == 1:
            sources[files_by_name[local_name][0]] = source

    if package.name in pty_packages:
        retained_pty_copies[package.name] = sum(source != 'LICENSE' for source in sources.values())
    print(f'{package.name} ({base[:8]} → {tip[:8]}, {len(sources)} copies)', file=sys.stderr)
    changed = 0
    for local, source in sorted(sources.items()):
        if before.get(source) != after.get(source):
            status = 'D' if source not in after else 'A' if source not in before else 'M'
            print(f'  {status} {local} <- {source}', file=sys.stderr)
            changed += 1
    print(f'  {changed} upstream changes', file=sys.stderr)

print(json.dumps(retained_pty_copies, sort_keys=True))
PY
  )
fi

# Local file: links resolve imports from their own package directories.
if [[ "${1:-}" != --test-only || "${2:-}" != --reuse-deps ]]; then
  for lock in packages/*/package-lock.json; do
    npm ci --prefix "$(dirname "$lock")" --no-audit --no-fund
  done
fi

if [[ "${1:-}" != --test-only ]]; then
  node --input-type=module - "$retained_pty_copies" <<'JS'
import { readFileSync, writeFileSync, globSync } from 'node:fs';
const lock = JSON.parse(readFileSync('packages/cube/package-lock.json', 'utf8'));
const packages = Object.fromEntries(globSync('packages/*/PROVENANCE.md').sort().map(path => [path.split('/')[1], path]));
// The fetched tip is for comparison. The applied baseline is recorded in PROVENANCE.
const orca = readFileSync(packages['pty-holder'], 'utf8').match(/stablyai\/orca@([a-f0-9]{40})/)[1];
const orcaPtyCopies = JSON.parse(process.argv[2]);
const upstream = { oar: lock.packages['node_modules/@botiverse/oar'].version, orca, syncedAt: new Date().toISOString(), packages, orcaPtyCopies };
writeFileSync('UPSTREAM.json', JSON.stringify(upstream, null, 2) + '\n');
JS
fi

# Build the holder bundles, Cube declarations, and orch-core before their consumers.
ordered=()
for name in pty-holder-protocol pty-holder pty-holder-write pty-holder-mirror cube orch-core orch; do
  ordered+=("packages/$name/package.json")
done
for manifest in packages/*/package.json; do
  case "${manifest%/package.json}" in
    packages/pty-holder-protocol|packages/pty-holder|packages/pty-holder-write|packages/pty-holder-mirror|packages/cube|packages/orch-core|packages/orch) continue ;;
  esac
  ordered+=("$manifest")
done

status=0
for manifest in "${ordered[@]}"; do
  package=${manifest%/package.json}
  if node -e 'process.exit(require(process.argv[1]).scripts?.test ? 0 : 1)' "./$manifest"; then
    npm test --prefix "$package" || status=1
  else
    printf '%s has no test script\n' "$package"
  fi
done
node --test scripts/pilot/*.test.mjs || status=1
node --test scripts/credential-boundary.test.mjs || status=1
exit "$status"
