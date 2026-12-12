#!/usr/bin/env python3
"""Local macOS inventory only. Never emit process arguments, plist environment or secrets."""
import hashlib, json, os, pathlib, plistlib, shutil, subprocess, sys

def command(args):
    return subprocess.run(args, capture_output=True, text=True, timeout=10).stdout.strip()

def runtime(data, pid):
    # Inspect only a named runtime. Never run a program found in a plist.
    args = data.get('ProgramArguments') or []
    program = data.get('Program') or (args[0] if isinstance(args, list) and args else '')
    if not isinstance(program, str):
        return {}
    path = pathlib.Path(program)
    if not path.is_absolute() or path.name not in {'bun', 'node', 'cloudflared'}:
        return {}
    result = {'executable': str(path)}
    try:
        resolved = path.resolve(strict=True)
        if not resolved.is_file():
            return result
        digest = hashlib.sha256()
        with resolved.open('rb') as stream:
            for chunk in iter(lambda: stream.read(1 << 20), b''):
                digest.update(chunk)
        result['executableSha256'] = digest.hexdigest()
        if pid and pid.isdigit():
            # Match the live process's text mapping to this file, including
            # its inode. A replaced file alone says nothing about a running job.
            mapped = command(['/usr/sbin/lsof', '-nP', '-a', '-t', '-p', pid, '-d', 'txt', '--', str(resolved)])
            result['runningFileConfirmed'] = pid in mapped.splitlines()
    except (OSError, RuntimeError, subprocess.TimeoutExpired):
        pass
    return result

if sys.platform != 'darwin':
    raise SystemExit("This inventory checks local macOS launchd jobs only.")

services = []
for directory, domain in [(pathlib.Path('/Library/LaunchDaemons'), 'system'), (pathlib.Path.home()/'Library/LaunchAgents', f'gui/{os.getuid()}')]:
    for file in sorted(directory.glob('*.plist')):
        try:
            with file.open('rb') as stream:
                data = plistlib.load(stream)
            label = data.get('Label', '')
            if not (label.startswith('io.mapae.') or 'cloudflared' in label):
                continue
            # Only the status words below, never launchctl's Environment or arguments.
            status = command(['/bin/launchctl', 'print', f'{domain}/{label}'])
            fields = {}
            for line in status.splitlines():
                stripped = line.strip()
                for field in ['state', 'pid', 'last exit code']:
                    if stripped.startswith(field + ' = '):
                        fields[field] = stripped.split(' = ', 1)[1]
            services.append({'service': f'{domain}/{label}', 'status': fields or 'not visible in this domain',
                **runtime(data, fields.get('pid')),
                **{k: data.get(k) for k in ['WorkingDirectory', 'StandardOutPath', 'StandardErrorPath', 'RunAtLoad', 'KeepAlive'] if k in data}})
        except (OSError, ValueError, subprocess.TimeoutExpired):
            services.append({'plist': str(file), 'error': 'unreadable'})
ports = []
for port in [3001, 8081, 8082, 8083, 8084]:
    pid = command(['/usr/sbin/lsof', '-nP', '-t', f'-iTCP:{port}', '-sTCP:LISTEN']).splitlines()
    ports.append({'port': port, 'pids': [int(p) for p in pid if p.isdigit()]})
disk = shutil.disk_usage(pathlib.Path.home())
print(json.dumps({'scope': 'local-macos', 'services': services, 'listeners': ports, 'freeDiskBytes': disk.free,
                  'freeDiskPercent': round(disk.free / disk.total * 100, 1)}, ensure_ascii=False, indent=2))
