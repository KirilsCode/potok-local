const {app, BrowserWindow, Menu, dialog, shell} = require('electron');
const {join} = require('node:path');
const fs = require('node:fs');
const {pathToFileURL} = require('node:url');
const mac = process.platform === 'darwin';
const origin = 'http://127.0.0.1:4317';
let win;
const { requestReset, finishReset } = require('./reset.cjs');
function reset(en, busy) {
  try {
    const result = requestReset(app, busy, () => dialog.showMessageBoxSync(win, {
      type: 'warning', defaultId: 0, cancelId: 0,
      buttons: en ? ['Cancel', 'Reset'] : ['Отмена', 'Сбросить'],
      message: en ? 'Reset Potok and restart?' : 'Сбросить Поток и перезапустить?',
      detail: en
        ? 'Local logins, tokens, settings, history, logs, checkpoints, backups, cookies and cache will be deleted. Sign in again after restart. External workspaces, exports and services are unchanged. Chrome may stay signed in.'
        : 'Удалятся локальные входы, токены, настройки, история, журналы, контрольные точки, резервные копии, cookies и кэш. После перезапуска потребуется новый вход. Внешние рабочие папки, экспорт и сервисы сохранятся. Chrome может сохранить вход.'
    }));
    if (result === 'busy') dialog.showErrorBox('Potok', en
      ? 'Finish active operations and close any separate Potok server first.'
      : 'Завершите активные операции и закройте отдельный сервер Потока.');
  } catch {
    dialog.showErrorBox('Potok', en ? 'Cannot start reset.' : 'Не удалось начать сброс.');
  }
}
app.setName('Potok');
app.setPath('userData',join(app.getPath('appData'),'Potok'));
if (mac) app.setPath('sessionData', app.getPath('userData'));
if (!app.requestSingleInstanceLock()) app.quit();
else {
  if (mac) {
    try { finishReset(app, process.argv); }
    catch {
      dialog.showErrorBox('Potok', 'Сброс не завершён. Часть данных могла сохраниться. / Reset incomplete. Some data may remain.');
      app.exit(1);
      return;
    }
  }
  app.on('second-instance', () => { win?.show(); win?.focus(); });
  app.whenReady().then(start).catch(error => {
    console.error(error.stack);
    dialog.showErrorBox('Поток', error.code === 'EADDRINUSE'
      ? 'Порт 4317 занят. Закройте другой экземпляр сервиса и повторите запуск.'
      : 'Не удалось запустить приложение. ' + error.message);
    app.quit();
  });
}
async function start() {
  const local = app.getPath('userData');
  const pointer = join(local,'workspace.txt');
  const workspace = fs.existsSync(pointer) ? fs.readFileSync(pointer,'utf8').trim() : local;
  if (fs.existsSync(join(workspace,'.env'))) process.loadEnvFile(join(workspace,'.env'));
  process.env.PORT = '4317';
  process.env.POTOK_DATA_DIR = join(workspace,'.data');
  process.env.PYTHONUTF8 = '1';
  process.env.PYTHONNOUSERSITE = '1';
  process.env.PYTHONDONTWRITEBYTECODE = '1';
  const python = join(process.resourcesPath,'python',mac?'bin/python3.13':'python.exe');
  process.env.POTOK_APPLE_PYTHON = process.env.POTOK_YTMUSIC_PYTHON = python;
  const {installExtension} = await import(pathToFileURL(join(__dirname,'lib/extension-update.mjs')).href);
  process.env.POTOK_EXTENSION_STATE = installExtension(join(__dirname,'spotify-browser'),local,app.getVersion());
  // Only reuse a running developer instance with the same frontend.
  const response = await fetch(origin+'/app.js',{signal:AbortSignal.timeout(1800)}).catch(()=>null);
  let busy = () => true;
  if (response) {
    if (!response.ok || await response.text() !== fs.readFileSync(join(__dirname,'public/app.js'),'utf8'))
      throw Object.assign(new Error(),{code:'EADDRINUSE'});
  } else {
    const {ready, setPowerManager, isBusy} = await import(pathToFileURL(join(__dirname,'server.mjs')).href);
    setPowerManager(require('electron').powerSaveBlocker);
    await ready;
    busy = isBusy;
  }
  const setMenu = en => Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{role:'appMenu'}] : []),
    {label:en?'Edit':'Правка',submenu:['undo','redo','separator','cut','copy','paste','selectAll'].map(role=>role==='separator'?{type:role}:{role})},
    {label:en?'Potok':'Поток',submenu:[
      {label:en?'Show Chrome extension folder':'Папка расширения Chrome',click:()=>shell.showItemInFolder(join(local,'spotify-browser'))},
      ...(mac ? [{label:en?'Reset application…':'Сбросить приложение…',click:()=>reset(en, busy)}] : []),
      {label:en?'Reload':'Обновить',role:'reload'}, {label:en?'Close':'Закрыть',role:'close'}
    ]}
  ]));
  win = new BrowserWindow({width:1060,height:800,minWidth:640,minHeight:580,
    ...(mac ? { frame:true, titleBarStyle:'default', titleBarOverlay:false } : {}),
    icon:join(process.resourcesPath,'Potok.png'),backgroundColor:'#101014',title:'Поток',show:false,
    webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
  const external = raw => {
    const u = new URL(raw);
    const documentation = (u.hostname === 'github.com' && /^\/KirilsCode\/potok-local\/releases(?:\/|$)/i.test(u.pathname))
      || (u.hostname === 'www.spotify.com' && u.pathname === '/account/privacy/')
      || (u.hostname === 'console.cloud.google.com' && u.pathname === '/apis/library/youtube.googleapis.com');
    if (u.protocol==='https:' && (documentation ||
      ['accounts.google.com','accounts.spotify.com','developer.spotify.com','open.spotify.com','music.apple.com','music.youtube.com','www.youtube.com'].includes(u.hostname)))
      void shell.openExternal(u.href);
  };
  win.webContents.session.setPermissionRequestHandler((_wc,_perm,callback)=>callback(false));
  win.webContents.setWindowOpenHandler(({url})=>{external(url);return {action:'deny'};});
  for (const event of ['will-navigate','will-redirect']) win.webContents.on(event,(e,url)=>{
    if (new URL(url).origin!==origin) { e.preventDefault(); external(url); }
  });
  win.webContents.on('did-navigate', (_event, url) => setMenu(new URL(url).pathname === '/en.html'));
  if (mac) {
    // Only reserve a traffic-light row if the client area starts at the window edge.
    win.webContents.on('dom-ready', () => {
      const inset = win.getContentBounds().y - win.getBounds().y;
      if (inset === 0 && !win.isFullScreen()) {
        win.webContents.insertCSS('.topbar { padding-block-start: 38px; }').catch(console.error);
      }
    });
  }
  await win.loadURL(origin+'/?demo=0#transfer');
  win.show();
  app.on('window-all-closed',()=>app.quit());
}
