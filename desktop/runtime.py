import hashlib, json, subprocess, sys
from pathlib import Path
for platform,(url,digest) in json.loads(Path('desktop/python.json').read_text()).items():
    path=Path('.build',platform)
    path.mkdir(exist_ok=True)
    archive=path/'py.tar.gz'
    if not archive.exists():
        subprocess.run(['curl','-fsSL','--retry','2',url,'-o',archive],check=True)
    if 'sha256:'+hashlib.sha256(archive.read_bytes()).hexdigest()!=digest:
        raise ValueError('Python digest mismatch')
    subprocess.run(['tar','-xzf',archive,'-C',path],check=True)
    libs=path/'python'/('Lib' if platform=='win' else 'lib/python3.13')/'site-packages'
    subprocess.run([sys.executable,'-m','pip','install','--only-binary=:all:','--platform','win_amd64' if platform=='win' else 'macosx_12_0_arm64','--python-version','3.13','--no-compile','--target',libs,'-r','requirements-apple.txt','-r','requirements-youtube.txt'],check=True)
