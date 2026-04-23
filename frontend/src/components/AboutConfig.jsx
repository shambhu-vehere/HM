/**
 * About — read-only overview of the running application and its license.
 *
 * Rendered as the first Configuration sub-tab. Two card-based sections:
 *
 *   1. System Details  — app name, version, build info, host info
 *   2. License Details — type, validity window, live status + countdown
 *
 * Data comes from `GET /api/license`, which joins the license JSON on disk
 * (license/license.json) with build metadata collected server-side. The
 * status chip (Active / Expired) and "expires in N days" countdown are
 * derived client-side from the expiry date so the UI stays correct even if
 * the page sits open across a day boundary.
 *
 * Every field that's useful for support is copyable via a one-click button
 * so operators can paste exact build info into tickets without re-typing.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  HiArrowPath,
  HiCheckCircle,
  HiXCircle,
  HiInformationCircle,
  HiDocumentDuplicate,
  HiServer,
  HiShieldCheck,
  HiClock,
  HiBuildingOffice2,
  HiCalendarDays,
} from "react-icons/hi2";
import { useApiBaseUrl } from "../contexts/ApiConfigContext";

/* ─── helpers ─────────────────────────────────────────────────────────── */

function formatBytes(n) {
  if (!n || Number.isNaN(n)) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = Number(n);
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(v >= 10 ? 0 : 1)} ${units[i]}`;
}

function formatUptime(seconds) {
  const s = Number(seconds) || 0;
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function formatDate(iso) {
  if (!iso) return "—";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "2-digit",
    });
  } catch {
    return iso;
  }
}

function formatDateTime(iso) {
  if (!iso) return "—";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString();
  } catch {
    return iso;
  }
}

function daysRemaining(expiry) {
  if (!expiry) return null;
  const exp = new Date(expiry);
  if (Number.isNaN(exp.getTime())) return null;
  exp.setHours(23, 59, 59, 999);
  return Math.ceil((exp.getTime() - Date.now()) / (24 * 60 * 60 * 1000));
}

/* ─── presentational atoms ────────────────────────────────────────────── */

function Card({ icon: Icon, title, subtitle, children, action }) {
  return (
    <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 overflow-hidden">
      <div className="flex items-center justify-between gap-3 px-6 py-4 border-b border-gray-100 dark:border-gray-700">
        <div className="flex items-center gap-3">
          {Icon && (
            <div className="p-2 rounded-lg bg-theme/10 text-theme">
              <Icon className="w-5 h-5" />
            </div>
          )}
          <div>
            <h3 className="text-base font-semibold text-gray-900 dark:text-gray-100">
              {title}
            </h3>
            {subtitle && (
              <p className="text-xs text-gray-500 dark:text-gray-400">{subtitle}</p>
            )}
          </div>
        </div>
        {action}
      </div>
      <div className="p-6">{children}</div>
    </div>
  );
}

function InfoRow({ label, value, copyValue, mono }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = useCallback(async () => {
    const text = String(copyValue ?? value ?? "");
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard API can fail on http origins; fall back to a hidden textarea.
      const el = document.createElement("textarea");
      el.value = text;
      document.body.appendChild(el);
      el.select();
      try {
        document.execCommand("copy");
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      } catch {
        /* best effort */
      }
      document.body.removeChild(el);
    }
  }, [copyValue, value]);

  return (
    <div className="flex items-start justify-between gap-4 py-2.5 border-b border-gray-100 dark:border-gray-700 last:border-b-0">
      <div className="text-sm text-gray-500 dark:text-gray-400 min-w-[140px] flex-shrink-0">
        {label}
      </div>
      <div className="flex items-center gap-2 min-w-0 flex-1 justify-end">
        <div
          className={`text-sm text-gray-900 dark:text-gray-100 break-all text-right ${
            mono ? "font-mono text-xs" : ""
          }`}
        >
          {value || <span className="text-gray-400">—</span>}
        </div>
        {value && (
          <button
            type="button"
            onClick={handleCopy}
            className="flex-shrink-0 text-gray-400 hover:text-theme transition-colors p-1 rounded hover:bg-gray-100 dark:hover:bg-gray-700"
            title={copied ? "Copied!" : "Copy"}
          >
            {copied ? (
              <HiCheckCircle className="w-4 h-4 text-green-500" />
            ) : (
              <HiDocumentDuplicate className="w-4 h-4" />
            )}
          </button>
        )}
      </div>
    </div>
  );
}

function StatusPill({ status }) {
  const active = status === "Active";
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold ${
        active
          ? "bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300"
          : "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300"
      }`}
    >
      {active ? (
        <HiCheckCircle className="w-4 h-4" />
      ) : (
        <HiXCircle className="w-4 h-4" />
      )}
      {status}
    </span>
  );
}

function CountdownBanner({ expiry, status }) {
  const days = daysRemaining(expiry);
  if (days == null) return null;

  if (status !== "Active") {
    const expiredDays = Math.abs(days);
    return (
      <div className="flex items-center gap-2 px-4 py-3 rounded-lg bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800">
        <HiXCircle className="w-5 h-5 flex-shrink-0" />
        <span className="text-sm font-medium">
          License expired {expiredDays === 0 ? "today" : `${expiredDays} day${expiredDays === 1 ? "" : "s"} ago`}
        </span>
      </div>
    );
  }

  if (days <= 30) {
    const tone = days <= 7
      ? "bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300 border-red-200 dark:border-red-800"
      : "bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800";
    return (
      <div className={`flex items-center gap-2 px-4 py-3 rounded-lg border ${tone}`}>
        <HiClock className="w-5 h-5 flex-shrink-0" />
        <span className="text-sm font-medium">
          Expires in {days} day{days === 1 ? "" : "s"} — renew to avoid service interruption
        </span>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2 px-4 py-3 rounded-lg bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-300 border border-green-200 dark:border-green-800">
      <HiCheckCircle className="w-5 h-5 flex-shrink-0" />
      <span className="text-sm font-medium">
        Expires in {days} days
      </span>
    </div>
  );
}

/* ─── page ────────────────────────────────────────────────────────────── */

export default function AboutConfig() {
  const apiBaseUrl = useApiBaseUrl();
  const [system, setSystem] = useState(null);
  const [license, setLicense] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`${apiBaseUrl}/license`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setSystem(data.system || null);
      setLicense(data.license || null);
    } catch (err) {
      setError(err.message || "Failed to load About information.");
    } finally {
      setLoading(false);
    }
  }, [apiBaseUrl]);

  useEffect(() => {
    load();
  }, [load]);

  const supportBundle = useMemo(() => {
    if (!system) return "";
    return [
      `Application: ${system.appName} v${system.version}`,
      `Build: ${system.buildInfo?.buildTime || "n/a"}`,
      `Node: ${system.buildInfo?.nodeVersion || "n/a"}`,
      `Platform: ${system.buildInfo?.platform || "n/a"} (${system.buildInfo?.arch || "n/a"})`,
      `Host: ${system.server?.hostname || "n/a"}`,
      `License: ${license?.license_type || "n/a"} — ${license?.status || "n/a"} (expires ${license?.expiry_date || "n/a"})`,
    ].join("\n");
  }, [system, license]);

  const copySupportBundle = useCallback(async () => {
    if (!supportBundle) return;
    try {
      await navigator.clipboard.writeText(supportBundle);
    } catch {
      /* best effort */
    }
  }, [supportBundle]);

  if (loading && !system) {
    return (
      <div className="flex items-center gap-3 text-gray-500 dark:text-gray-400">
        <HiArrowPath className="w-5 h-5 animate-spin" />
        Loading About information…
      </div>
    );
  }

  if (error && !system) {
    return (
      <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 rounded-lg p-4">
        <div className="font-semibold">Failed to load About information</div>
        <div className="text-sm mt-1">{error}</div>
        <button
          type="button"
          onClick={load}
          className="mt-3 inline-flex items-center gap-2 px-3 py-1.5 bg-red-600 text-white text-sm rounded-lg hover:bg-red-700"
        >
          <HiArrowPath className="w-4 h-4" /> Retry
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header with refresh */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100">
            About {system?.appName || "Application"}
          </h2>
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
            System, build and license information for this deployment.
          </p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={copySupportBundle}
            disabled={!supportBundle}
            className="inline-flex items-center gap-2 px-3 py-2 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-sm text-gray-700 dark:text-gray-200 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50"
            title="Copy a support-ready summary to clipboard"
          >
            <HiDocumentDuplicate className="w-4 h-4" /> Copy support info
          </button>
          <button
            type="button"
            onClick={load}
            className="inline-flex items-center gap-2 px-3 py-2 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-sm text-gray-700 dark:text-gray-200 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700"
          >
            <HiArrowPath className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Countdown / status banner */}
      {license && (
        <CountdownBanner expiry={license.expiry_date} status={license.status} />
      )}

      {/* Two-column card grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* System Details */}
        <Card
          icon={HiInformationCircle}
          title="System Details"
          subtitle="Application and runtime information"
        >
          <InfoRow label="Application Name" value={system?.appName} />
          <InfoRow label="Company" value={system?.companyName} />
          <InfoRow label="Version" value={system?.version} mono />
          <InfoRow
            label="Build Time"
            value={formatDateTime(system?.buildInfo?.buildTime)}
            copyValue={system?.buildInfo?.buildTime}
          />
          <InfoRow label="Node Runtime" value={system?.buildInfo?.nodeVersion} mono />
          <InfoRow label="Platform" value={system?.buildInfo?.platform} />
          <InfoRow label="Architecture" value={system?.buildInfo?.arch} mono />
        </Card>

        {/* Server Details */}
        <Card
          icon={HiServer}
          title="Server Details"
          subtitle="Host where the backend is running"
        >
          <InfoRow label="Hostname" value={system?.server?.hostname} mono />
          <InfoRow label="CPU Cores" value={system?.server?.cpuCount} />
          <InfoRow
            label="Total Memory"
            value={formatBytes(system?.server?.totalMemoryBytes)}
          />
          <InfoRow
            label="System Uptime"
            value={formatUptime(system?.server?.uptimeSeconds)}
          />
        </Card>
      </div>

      {/* License Details — full width for emphasis */}
      <Card
        icon={HiShieldCheck}
        title="License Details"
        subtitle="Current license and validity window"
        action={license ? <StatusPill status={license.status} /> : null}
      >
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
          <div className="p-4 rounded-lg bg-gray-50 dark:bg-gray-900/40 border border-gray-100 dark:border-gray-700">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400 mb-2">
              <HiBuildingOffice2 className="w-4 h-4" /> License Type
            </div>
            <div className="text-lg font-semibold text-gray-900 dark:text-gray-100">
              {license?.license_type || "—"}
            </div>
          </div>
          <div className="p-4 rounded-lg bg-gray-50 dark:bg-gray-900/40 border border-gray-100 dark:border-gray-700">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400 mb-2">
              <HiCalendarDays className="w-4 h-4" /> Validity
            </div>
            <div className="text-sm font-medium text-gray-900 dark:text-gray-100">
              {formatDate(license?.start_date)} → {formatDate(license?.expiry_date)}
            </div>
          </div>
          <div className="p-4 rounded-lg bg-gray-50 dark:bg-gray-900/40 border border-gray-100 dark:border-gray-700">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400 mb-2">
              <HiClock className="w-4 h-4" /> Days Remaining
            </div>
            <div
              className={`text-lg font-semibold ${
                license?.status === "Active"
                  ? (license?.days_remaining ?? 0) <= 7
                    ? "text-red-600 dark:text-red-400"
                    : (license?.days_remaining ?? 0) <= 30
                      ? "text-amber-600 dark:text-amber-400"
                      : "text-green-600 dark:text-green-400"
                  : "text-red-600 dark:text-red-400"
              }`}
            >
              {license?.status === "Active"
                ? `${license?.days_remaining ?? 0} day${license?.days_remaining === 1 ? "" : "s"}`
                : "Expired"}
            </div>
          </div>
        </div>

        <div className="border-t border-gray-100 dark:border-gray-700 pt-4">
          <InfoRow label="Licensed To" value={license?.licensee} />
          <InfoRow label="Start Date" value={formatDate(license?.start_date)} copyValue={license?.start_date} />
          <InfoRow label="Expiry Date" value={formatDate(license?.expiry_date)} copyValue={license?.expiry_date} />
          <InfoRow label="Status" value={license?.status} />
        </div>

        <div className="mt-6 p-4 rounded-lg bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 text-blue-800 dark:text-blue-200 text-sm flex items-start gap-2">
          <HiInformationCircle className="w-5 h-5 flex-shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold">Upload / Update License</div>
            <div className="text-xs mt-0.5 opacity-90">
              To update the license, edit{" "}
              <code className="font-mono px-1 py-0.5 rounded bg-blue-100 dark:bg-blue-800/50">
                license/license.json
              </code>{" "}
              or use the secured <code className="font-mono px-1 py-0.5 rounded bg-blue-100 dark:bg-blue-800/50">PUT /api/license</code> endpoint.
              A managed upload UI is planned for a future release.
            </div>
          </div>
        </div>
      </Card>
    </div>
  );
}
