from pathlib import Path
from struct import pack
def chunk(key, data):
    return key.encode()+pack('>I',len(data)+8)+data
data=b''
for key,size in [('icp4','16x16'),('icp5','32x32'),('icp6','32x32@2x'),('ic07','128x128'),('ic08','256x256'),('ic09','512x512'),('ic10','512x512@2x')]:
    data+=chunk(key,Path('.build/Potok.iconset/icon_'+size+'.png').read_bytes())
Path('.build/Potok.icns').write_bytes(chunk('icns',data))
