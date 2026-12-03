#!/system/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Android side, after boot: turn on "Install unknown apps" for Aurora Store
# while that app-op is still at its default, so a user who turns it off
# keeps it off. Aurora installs nothing until it is on.
op=REQUEST_INSTALL_PACKAGES
case "$(cmd appops get com.aurora.store $op 2>&1)" in
"No operations."* | *"$op: default"*) cmd appops set com.aurora.store $op allow ;;
esac
