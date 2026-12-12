"""Describe a merged firmware image for the page's Flash dialog: version, size, checksum and build."""
import hashlib, json, re, sys, datetime, pathlib
image, source, commit, out = (pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2]), sys.argv[3], pathlib.Path(sys.argv[4]))
firmware = re.search(r'#define FIRMWARE "([^"]+)"', source.read_text()).group(1)
data = image.read_bytes()
assert data[0x8000:0x8002] == b'\xaa\x50' and data[0x1000] == 0xE9, 'not a merged ESP32 image'
out.write_text(json.dumps({
    'firmware': firmware, 'version': firmware.rsplit('/', 1)[-1], 'chip': 'ESP32', 'offset': '0x0',
    'file': image.name, 'size': len(data), 'sha256': hashlib.sha256(data).hexdigest(),
    'commit': commit[:7], 'built': datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%d'),
}, indent=2) + '\n')
print(out.read_text())
