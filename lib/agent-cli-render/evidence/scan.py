import re
from pathlib import Path

root = Path.cwd()
files = sorted(p for p in root.rglob('*') if p.is_file() and
               not ({'.verification', 'node_modules'} & set(p.relative_to(root).parts)) and
               p.name not in {'MANIFEST.sha256', 'scans.log'})
credential = {
    'jwt': r'\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b',
    'key-prefix': r'\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|(?:AKIA|ASIA)[A-Z0-9]{16})\b',
    'bearer': r'\bBearer\s+[A-Za-z0-9._~+/-]{8,}',
    'email': r'[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}',
    'private-key': r'-----BEGIN [A-Z ]*PRIVATE KEY-----',
}
egress = {
    'http-url': r'https?://',
    'network-or-child-process-import': r'node:(?:https?|http2|net|tls|dns|dgram|child_process)\b',
    'network-api-call': r'\b(?:fetch|WebSocket|EventSource)\s*\(',
    'process-side-effect': r'\bprocess\.(?:env|exit|stdout|stderr)\b',
}

print('command=python3 -B evidence/scan.py')
print(f'cwd={root}')
print('Scanned text artifacts including archived stdout/stderr and generated snapshots.')
print('Scope excludes temporary verification data, scan output itself, and the seal.')
print('Credential patterns')
total = 0
for label, pattern in credential.items():
    count = sum(len(re.findall(pattern, file.read_text(), flags=re.I)) for file in files)
    total += count
    print(f'{label}={count}  {pattern}')

code = [file for file in files if file.suffix == '.mjs']
print('Runtime and test source patterns')
for label, pattern in egress.items():
    count = sum(len(re.findall(pattern, file.read_text())) for file in code)
    total += count
    print(f'{label}={count}  {pattern}')
print(f'artifact-files={len(files)} source-files={len(code)} hits={total}')
print(f'exit={int(bool(total))}')
raise SystemExit(bool(total))
