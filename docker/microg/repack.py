import struct
import sys
import zipfile

ALIGN = 4
src, out = sys.argv[1], sys.argv[2]
replacements = dict(a.split("=", 1) for a in sys.argv[3:])

with zipfile.ZipFile(src) as zin, open(out, "wb") as fp, zipfile.ZipFile(fp, "w") as zout:
    for info in zin.infolist():
        if info.filename in replacements:
            data = open(replacements.pop(info.filename), "rb").read()
        else:
            data = zin.read(info)
        new = zipfile.ZipInfo(info.filename, date_time=info.date_time)
        new.compress_type = info.compress_type
        new.external_attr = info.external_attr
        if new.compress_type == zipfile.ZIP_STORED:
            data_start = fp.tell() + 30 + len(new.filename.encode()) + 6
            pad = -data_start % ALIGN
            new.extra = struct.pack("<HHH", 0xD935, 2 + pad, ALIGN) + b"\0" * pad
        zout.writestr(new, data)
if replacements:
    sys.exit(f"not in {src}: {', '.join(replacements)}")

with zipfile.ZipFile(out) as z, open(out, "rb") as f:
    for i in z.infolist():
        if i.compress_type != zipfile.ZIP_STORED:
            continue
        f.seek(i.header_offset + 26)
        name_len, extra_len = struct.unpack("<HH", f.read(4))
        start = i.header_offset + 30 + name_len + extra_len
        if start % ALIGN:
            sys.exit(f"{i.filename}: data at {start} not {ALIGN}-byte aligned")
    if z.testzip() is not None:
        sys.exit(f"{out}: CRC mismatch")
