"""Build both portable targets on macOS, with an explicit allowlist."""
from pathlib import Path
import hashlib, json, shutil, subprocess, plistlib, zipfile
run=lambda *args: subprocess.run(args,check=True)
version=json.loads(Path('package.json').read_text())['version']
out=Path('dist')
out.mkdir(exist_ok=True)
build=Path('.build')
checks={'mac':('darwin-arm64','4b70082b29acbb746d1a0d4f20290ca7f988f2c07a29a2082b2b3b88bac79b1e'),
        'win':('win32-x64','995589212d0daceb6e37e828dcc565765c343aba9bf2b7acbc4f912c8b1be3b3')}
for key,(platform,digest) in checks.items():
    mac=key=='mac'
    name='electron-v45.8.2-'+platform+'.zip'
    archive=build/name
    if not archive.exists():
        run('curl','-fsSL','https://github.com/electron/electron/releases/download/v45.8.2/'+name,'-o',archive)
    if hashlib.sha256(archive.read_bytes()).hexdigest()!=digest:
        raise ValueError(name)
    bundle=out/('Поток.app' if mac else 'Potok-Windows')
    temp=build/'shell' if mac else build/'windows'
    if not bundle.exists():
        if not temp.exists(): run('ditto','-x','-k',archive,temp)
        if mac:
            shutil.copytree(temp/'Electron.app',bundle,symlinks=True)
        else:
            shutil.copytree(temp,bundle)
            (bundle/'electron.exe').rename(bundle/'Potok.exe')
    resources=bundle/'Contents/Resources' if mac else bundle/'resources'
    (resources/'default_app.asar').unlink(missing_ok=True)
    if mac:
        plist=bundle/'Contents/Info.plist'
        info=plistlib.loads(plist.read_bytes())
        info.update(CFBundleDisplayName='Поток',CFBundleName='Potok',CFBundleIdentifier='app.potok.transfer',
                    CFBundleShortVersionString=version,CFBundleVersion=version,LSApplicationCategoryType='public.app-category.music')
        info.pop('ElectronAsarIntegrity',None)
        plist.write_bytes(plistlib.dumps(info))
        for filename in ['LICENSE','LICENSES.chromium.html']: shutil.copy2(temp/filename,resources)
        if (build/'Potok.icns').exists(): shutil.copy2(build/'Potok.icns',resources/'electron.icns')
    shutil.copy2(build/'Potok.iconset/icon_256x256.png',resources/'Potok.png')
    if not (resources/'python').exists():
        shutil.copytree(build/key/'python',resources/'python',symlinks=True,ignore=shutil.ignore_patterns('__pycache__','*.pyc'))
    app=resources/'app'
    app.mkdir(exist_ok=True)
    for folder in ['lib','public','spotify-browser']:
        for file in Path(folder).iterdir():
            if (folder == "public" and file.match("help-*.png")) or file.suffix in ('.js','.mjs','.py','.css','.html','.json'):
                (app/folder).mkdir(exist_ok=True)
                shutil.copy2(file,app/file)
    for locale in ['en', 'ru']:
        messages = Path('spotify-browser', '_locales', locale, 'messages.json')
        (app/messages.parent).mkdir(parents=True, exist_ok=True)
        shutil.copy2(messages, app/messages)
    for file in ['desktop/main.cjs','server.mjs']: shutil.copy2(file,app)
    (app/'package.json').write_text(json.dumps(dict(name='potok',productName='Potok',main='main.cjs',version=version,type='module')))
    if mac:
        run('codesign','--force','--deep','--sign','-',bundle)
        run('codesign','--verify','--deep','--strict',bundle)
    else:
        with zipfile.ZipFile(out/'Potok-Windows-x64.zip','w',zipfile.ZIP_DEFLATED,compresslevel=2) as z:
            for file in bundle.rglob('*'):
                if file.is_file(): z.write(file,file.relative_to(out))
