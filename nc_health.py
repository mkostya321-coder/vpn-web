"""Pure helpers for NC health monitoring; no credentials or network actions."""
import math
from datetime import datetime
from zoneinfo import ZoneInfo

TB = 10**12

def month_key():
    return datetime.now(ZoneInfo("Europe/Moscow")).strftime("%Y-%m")

def nonnegative_int(value):
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if value >= 0 else None
    if isinstance(value, str) and value.isdecimal() and len(value) <= 20:
        return int(value)
    return None

def remna_nodes(data):
    rows = data.get("nodes") if isinstance(data, dict) else data
    if not isinstance(rows, list) or any(not isinstance(x, dict) for x in rows):
        raise ValueError("Unexpected node response")
    return rows

def select_remote(rows, ref, name, ip):
    # Explicit reference wins; avoid ambiguous matches and never guess by country.
    ref = (ref or "").strip().casefold()
    if ref:
        matches = [r for r in rows if any(str(r.get(k, "")).casefold() == ref for k in ("uuid", "name", "address"))]
    else:
        matches = [r for r in rows if str(r.get("name", "")).casefold() == name.casefold() or (ip and r.get("address") == ip)]
    return matches[0] if len(matches) == 1 else None

def remote_summary(remote):
    if remote is None:
        return None
    connected = remote.get("isConnected")
    disabled = remote.get("isDisabled")
    return {
        "name": str(remote.get("name", ""))[:100],
        "connected": connected if isinstance(connected, bool) else None,
        "disabled": disabled if isinstance(disabled, bool) else None,
        "online": nonnegative_int(remote.get("usersOnline")) if connected is True and disabled is not True else None,
    }

def usage_delta(previous, current, seconds):
    if not previous or seconds <= 0:
        return None
    # Compare uptime to wall time to detect reboots and counter resets.
    if current["uptime"] < previous["uptime"] or abs(current["uptime"]-previous["uptime"]-seconds) > 20:
        return None
    if any(current[k] < previous[k] for k in ("rx","tx")):
        return None
    return sum(current[k]-previous[k] for k in ("rx","tx"))

def limit_issue(used, limit):
    if not limit or used is None:
        return None
    ratio = used / limit
    if ratio >= 1: return "Лимит трафика по оценке достигнут (≥ 100%)"
    if ratio >= .95: return "Трафик: ≥ 95% лимита по оценке"
    if ratio >= .8: return "Трафик: ≥ 80% лимита по оценке"
    return None


# These containers run on the separate management VPS, not on NC VPN nodes.
# Match only exact known panel service names. Never match prefixes, because
# remnawave-node / remnanode are actual VPN-node services.
PANEL_ONLY_SERVICES = frozenset({
    "remnawave",
    "remnawave-panel",
    "remnawave-db",
    "remnawave-postgres",
    "remnawave-redis",
    "remnawave-valkey",
    "remnawave-subscription-page",
})

def split_node_services(services):
    """Keep actual node services monitored; keep panel names separate for UI.
    All entries in nc_nodes represent VPN exit nodes. The panel is monitored
    centrally through the existing authenticated Remnawave API checks.
    """
    required, panel_only = {}, {}
    for name, state in services.items():
        target = panel_only if name.strip().casefold() in PANEL_ONLY_SERVICES else required
        target[name] = state
    return required, panel_only
