import sys
import xml.etree.ElementTree as ET

A = "{http://schemas.android.com/apk/res/android}"
framework, apps = sys.argv[1], sys.argv[2:]

privileged = {
    p.get(A + "name")
    for p in ET.parse(framework).getroot().iter("permission")
    if "privileged" in p.get(A + "protectionLevel", "").split("|")
}

print('<?xml version="1.0" encoding="utf-8"?>')
print("<permissions>")
for manifest in apps:
    root = ET.parse(manifest).getroot()
    pkg = root.get("package")
    declared = {p.get(A + "name") for p in root.iter("permission")}
    requested = sorted({u.get(A + "name") for u in root.iter("uses-permission")})
    granted = [r for r in requested if r in privileged and r not in declared]
    print(f'    <privapp-permissions package="{pkg}">')
    for r in granted:
        print(f'        <permission name="{r}"/>')
    print("    </privapp-permissions>")
    print(f"{pkg}: {len(granted)} of {len(requested)} requested permissions are privileged", file=sys.stderr)
print("</permissions>")
