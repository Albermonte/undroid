import re
import sys

path = sys.argv[1]
src = open(path).read()
head = ".method public final generatePackageInfo(Lcom/android/server/pm/pkg/PackageStateInternal;JI)Landroid/content/pm/PackageInfo;"
start = src.index(head)
end = src.index(".end method", start)
body = src[start:end]
if "MicrogSpoof" in body:
    sys.exit("already patched")
call = (
    "    invoke-static {{{r}}}, Lcom/android/server/pm/MicrogSpoof;->apply(Landroid/content/pm/PackageInfo;)Landroid/content/pm/PackageInfo;\n\n"
    "    move-result-object {r}\n\n"
    "    return-object {r}\n"
)
patched, n = re.subn(r"^    return-object ([vp]\d+)\n", lambda m: call.format(r=m.group(1)), body, flags=re.M)
if n == 0:
    sys.exit("no return-object in generatePackageInfo")
open(path, "w").write(src[:start] + patched + src[end:])
print(f"generatePackageInfo: {n} returns hooked")
