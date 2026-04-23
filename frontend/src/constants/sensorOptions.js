/**
 * Central catalog of predefined sensors users can pick from in the device
 * configuration form. Each entry has a stable `value` (what the backend
 * polls) plus a human label and a short description for the dropdown.
 *
 * The list is intentionally curated to match what `pollOsSensors` and
 * `pollIloSensors` already know how to handle. When a user adds a value
 * that's not in this list (via the "Custom…" option) it's still accepted
 * and just treated as a systemd unit name by the OS poller.
 */

export const OS_SENSOR_OPTIONS = [
  {
    value: "Ping",
    label: "Ping",
    description: "ICMP reachability check",
    group: "Health",
  },
  {
    value: "CPU Load",
    label: "CPU Load",
    description: "CPU utilization percentage",
    group: "Health",
  },
  {
    value: "Memory",
    label: "Memory",
    description: "RAM usage percentage",
    group: "Health",
  },
  {
    value: "Disk /",
    label: "Disk (root)",
    description: "Disk usage of /",
    group: "Health",
  },
  {
    value: "Partitions",
    label: "Disk Free (all partitions)",
    description: "One tile per mounted filesystem — /, /boot, /var, …",
    group: "Health",
    virtual: true,
  },
  {
    value: "Network Ports",
    label: "Network Ports (all interfaces)",
    description: "One tile per network interface with UP/DOWN + traffic rate",
    group: "Health",
    virtual: true,
  },
  { value: "probe", label: "Probe service", description: "systemctl is-active probe", group: "Services" },
  { value: "logstash", label: "Logstash", description: "systemctl is-active logstash", group: "Services" },
  { value: "recon", label: "Recon", description: "systemctl is-active recon", group: "Services" },
  { value: "elasticsearch", label: "Elasticsearch", description: "systemctl is-active elasticsearch", group: "Services" },
  { value: "kibana", label: "Kibana", description: "systemctl is-active kibana", group: "Services" },
  { value: "nginx", label: "Nginx", description: "systemctl is-active nginx", group: "Services" },
  { value: "apache2", label: "Apache", description: "systemctl is-active apache2", group: "Services" },
  { value: "mysql", label: "MySQL", description: "systemctl is-active mysql", group: "Services" },
  { value: "postgresql", label: "PostgreSQL", description: "systemctl is-active postgresql", group: "Services" },
  { value: "redis-server", label: "Redis", description: "systemctl is-active redis-server", group: "Services" },
  { value: "docker", label: "Docker", description: "systemctl is-active docker", group: "Services" },
  { value: "sshd", label: "SSH daemon", description: "systemctl is-active sshd", group: "Services" },
  { value: "ntp", label: "NTP", description: "systemctl is-active ntp", group: "Services" },
  { value: "kubelet", label: "Kubelet", description: "systemctl is-active kubelet", group: "Services" },
];

/**
 * Sensor catalogue for network switches. Matches the switch poller's
 * emission contract:
 *   - "Uptime"        -> emits `sys.uptimeSec`
 *   - "System Health" -> emits `sys.cpuPct`, `sys.memPct`, and their statuses
 *   - "Network Ports" -> virtual, expands into one tile per physical port
 *                        (the SwitchesConfig Target Picker picks which
 *                        physical ports to actually monitor).
 * Anything not in `sensors[]` is skipped by the backend (not collected,
 * not displayed) — matches "only the selected sensors should be collected".
 */
export const SWITCH_SENSOR_OPTIONS = [
  {
    value: "Uptime",
    label: "Uptime",
    description: "sysUpTime (system running time)",
    group: "Health",
  },
  {
    value: "System Health",
    label: "System Health",
    description: "CPU and memory utilization",
    group: "Health",
  },
  {
    value: "Network Ports",
    label: "Network Ports (physical)",
    description: "One tile per physical switch port. Logical / virtual ports are hidden.",
    group: "Health",
    virtual: true,
  },
];

export const ILO_SENSOR_OPTIONS = [
  { value: "BIOS/Hardware Health", label: "BIOS / Hardware Health", description: "Overall BIOS and hardware status", group: "Hardware" },
  { value: "Fans", label: "Fans", description: "Fan status and speed", group: "Hardware" },
  { value: "Fan Redundancy", label: "Fan Redundancy", description: "Fan redundancy state", group: "Hardware" },
  { value: "Temperatures", label: "Temperatures", description: "Chassis and component temperatures", group: "Hardware" },
  { value: "Power", label: "Power", description: "Power consumption", group: "Power" },
  { value: "Power Supplies", label: "Power Supplies", description: "PSU health", group: "Power" },
  { value: "Smart Storage Energy Pack", label: "Smart Storage Energy Pack", description: "Battery backup status", group: "Power" },
  { value: "Storage", label: "Storage", description: "Overall storage subsystem health", group: "Storage" },
  { value: "Physical Drive 1", label: "Physical Drive 1", description: "Status of physical drive slot 1", group: "Storage" },
  { value: "Physical Drive 2", label: "Physical Drive 2", description: "Status of physical drive slot 2", group: "Storage" },
  { value: "Network", label: "Network", description: "Network adapter health", group: "Network" },
  { value: "Processors", label: "Processors", description: "CPU health", group: "Compute" },
  { value: "Memory", label: "Memory", description: "Memory module health", group: "Compute" },
];

/**
 * Utility to resolve a label for a raw sensor value (falls back to the raw
 * string when the sensor was custom-added). Accepts either a plain string
 * or a `{name, configPath}` object (devices.json supports both).
 */
export function sensorDisplayName(raw, options) {
  const name = typeof raw === "string" ? raw : raw?.name || "";
  if (!name) return "";
  const match = (options || []).find(
    (o) => o.value.toLowerCase() === name.toLowerCase()
  );
  return match ? match.label : name;
}
