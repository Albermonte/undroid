import re
import sys

path = sys.argv[1]
src = open(path).read()
head = ".method public final getKeyguardDrawnTimeout()J"
start = src.index(head)
end = src.index(".end method", start)
body = src[start:end]
if "undroid_keyguard_wait" in body:
    sys.exit("getKeyguardDrawnTimeout: already patched")
pwm = "Lcom/android/server/policy/PhoneWindowManager;"
check = (
    "    iget-object {r}, p0, {pwm}->mKeyguardDelegate:Lcom/android/server/policy/keyguard/KeyguardServiceDelegate;\n\n"
    "    if-eqz {r}, :undroid_keyguard_unbound\n\n"
    "    iget-object {r}, {r}, Lcom/android/server/policy/keyguard/KeyguardServiceDelegate;->mKeyguardService:Lcom/android/server/policy/keyguard/KeyguardServiceWrapper;\n\n"
    "    if-nez {r}, :undroid_keyguard_wait\n\n"
    "    :undroid_keyguard_unbound\n"
    "    iget-object {r}, p0, {pwm}->mLockPatternUtils:Lcom/android/internal/widget/LockPatternUtils;\n\n"
    "    iget {r2}, p0, {pwm}->mCurrentUserId:I\n\n"
    "    invoke-virtual {{{r}, {r2}}}, Lcom/android/internal/widget/LockPatternUtils;->isSecure(I)Z\n\n"
    "    move-result {r}\n\n"
    "    if-nez {r}, :undroid_keyguard_wait\n\n"
    "    const-wide/16 {r}, 0x0\n\n"
    "    return-wide {r}\n\n"
    "    :undroid_keyguard_wait\n"
    "{boot}"
)
patched, n = re.subn(
    r"^(    const-wide/16 v(\d+), 0x1388\n\n    return-wide v\2\n)",
    lambda m: check.format(pwm=pwm, r=f"v{m.group(2)}", r2=f"v{int(m.group(2)) + 1}", boot=m.group(1)),
    body,
    flags=re.M,
)
if n != 1:
    sys.exit(f"getKeyguardDrawnTimeout: {n} 5000 ms boot timeouts, expected 1")
open(path, "w").write(src[:start] + patched + src[end:])
print("getKeyguardDrawnTimeout: no boot wait while the keyguard service is unbound and no secure lock screen is set")
