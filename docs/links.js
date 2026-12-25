const parts=location.pathname.split('/').filter(Boolean);
const repo=location.hostname.endsWith('.github.io') ? 'https://github.com/'+location.hostname.split('.')[0]+'/'+(parts[0]||'potok') : null;
if(repo && document.getElementById('download')){document.getElementById('download').href=repo+'/releases/latest';document.getElementById('source').href=repo;}

if(repo && document.getElementById('release')) document.getElementById('release').href=repo+'/releases/latest';
