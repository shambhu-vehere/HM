import { useMemo, useState } from "react";
import {
  HiInformationCircle,
  HiXMark,
  HiEye,
  HiEyeSlash,
  HiChevronDown,
} from "react-icons/hi2";

/**
 * Glass-styled "Credentials Details" form used for both the Create User and
 * Edit User flows. The layout matches the design reference:
 *
 *   ┌──────────────────────────────────────────────────────┐
 *   │  (i) No Default Email Found! ...                  ✕  │
 *   ├──────────────────────────────────────────────────────┤
 *   │  Credentials Details              * Required Field   │
 *   │  ────────────────────────────────────────────────    │
 *   │  Username *          Profile Name *                  │
 *   │  Password *          Confirm Password *              │
 *   │  Role *                                              │
 *   │                                                      │
 *   │  [ Create ]  [ Cancel ]                              │
 *   └──────────────────────────────────────────────────────┘
 *
 * Validation:
 *   - Required fields (username, password, confirm, role) must be non-empty
 *   - Password === Confirm Password
 *   - In edit mode, password & confirm are optional; role/profile are edited
 *     in-place and a blank password field means "don't change password".
 *
 * The Create button stays disabled until validation passes so reviewers can
 * tell at a glance whether the form is ready to submit.
 */
export default function UserFormModal({
  title,
  roles,
  editing = false,
  defaultRole,
  defaultUsername = "",
  defaultProfileName = "",
  onSubmit,
  onCancel,
}) {
  const [banner, setBanner] = useState(true);
  const [username, setUsername] = useState(defaultUsername);
  const [profileName, setProfileName] = useState(defaultProfileName);
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [role, setRole] = useState(defaultRole || roles[0]?.name || "");
  const [showPw, setShowPw] = useState(false);
  const [showConfirmPw, setShowConfirmPw] = useState(false);
  const [submitError, setSubmitError] = useState("");

  const passwordMismatch =
    (password || confirmPassword) && password !== confirmPassword;

  const canSubmit = useMemo(() => {
    if (!role) return false;
    if (editing) {
      // Edit requires nothing mandatory, but if a password is typed it must match.
      if (password || confirmPassword) return password === confirmPassword && password.length > 0;
      return true;
    }
    return (
      username.trim().length > 0 &&
      password.length > 0 &&
      confirmPassword.length > 0 &&
      password === confirmPassword
    );
  }, [editing, username, password, confirmPassword, role]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitError("");
    try {
      await onSubmit({
        username: username.trim(),
        profileName: profileName.trim(),
        password,
        role,
      });
    } catch (err) {
      setSubmitError(err?.message || "Save failed");
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      {/* Scrim */}
      <div className="absolute inset-0 bg-slate-950/70 backdrop-blur-sm" onClick={onCancel} />

      {/* Glass panel */}
      <div
        className="relative w-full max-w-3xl rounded-xl border border-white/10 shadow-2xl
                   bg-slate-900/70 backdrop-blur-xl
                   text-slate-100
                   before:absolute before:inset-0 before:rounded-xl before:pointer-events-none
                   before:bg-gradient-to-b before:from-white/10 before:to-transparent"
      >
        <div className="relative p-6">
          {/* Title bar */}
          <div className="flex items-center justify-between">
            <h2 className="text-xl font-semibold tracking-tight text-white">{title}</h2>
            <button
              type="button"
              onClick={onCancel}
              className="p-1 rounded text-slate-300 hover:text-white hover:bg-white/10"
              aria-label="Close"
            >
              <HiXMark className="w-5 h-5" />
            </button>
          </div>

          {/* Info banner — only when creating a user */}
          {!editing && banner && (
            <div className="mt-4 flex items-start gap-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200">
              <HiInformationCircle className="mt-0.5 w-5 h-5 text-emerald-400 shrink-0" />
              <p className="flex-1 leading-relaxed">
                No Default Email Found! Please set up a default email to enable sending a
                temporary password for new user creation via the user's email.
              </p>
              <button
                type="button"
                onClick={() => setBanner(false)}
                className="shrink-0 text-emerald-300/80 hover:text-emerald-200"
                aria-label="Dismiss"
              >
                <HiXMark className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Section heading */}
          <div className="mt-5 flex items-end justify-between border-b border-white/10 pb-2">
            <h3 className="text-lg font-semibold text-white">Credentials Details</h3>
            <span className="text-xs text-rose-400">* Required Field</span>
          </div>

          <form onSubmit={handleSubmit} className="mt-5 space-y-5">
            {/* Row 1: Username + Profile Name */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <Field label="Username" required>
                <GlassInput
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="Enter Username"
                  disabled={editing}
                  autoFocus={!editing}
                  required={!editing}
                />
              </Field>
              <Field label="Profile Name">
                <GlassInput
                  value={profileName}
                  onChange={(e) => setProfileName(e.target.value)}
                  placeholder="Enter Name"
                />
              </Field>
            </div>

            {/* Row 2: Password + Confirm Password (password optional in edit) */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <Field
                label={editing ? "Reset Password" : "Password"}
                required={!editing}
                hint={editing ? "Leave blank to keep the current password" : null}
              >
                <GlassInput
                  type={showPw ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter Password"
                  autoComplete="new-password"
                  required={!editing}
                  trailing={
                    <button
                      type="button"
                      onClick={() => setShowPw((s) => !s)}
                      className="p-1 text-slate-300 hover:text-white"
                      aria-label="Toggle password visibility"
                      tabIndex={-1}
                    >
                      {showPw ? <HiEyeSlash className="w-4 h-4" /> : <HiEye className="w-4 h-4" />}
                    </button>
                  }
                />
              </Field>
              <Field
                label="Confirm Password"
                required={!editing || password.length > 0}
                error={passwordMismatch ? "Passwords do not match" : null}
              >
                <GlassInput
                  type={showConfirmPw ? "text" : "password"}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Confirm Password"
                  autoComplete="new-password"
                  required={!editing || password.length > 0}
                  invalid={Boolean(passwordMismatch)}
                  trailing={
                    <button
                      type="button"
                      onClick={() => setShowConfirmPw((s) => !s)}
                      className="p-1 text-slate-300 hover:text-white"
                      aria-label="Toggle confirm password visibility"
                      tabIndex={-1}
                    >
                      {showConfirmPw ? <HiEyeSlash className="w-4 h-4" /> : <HiEye className="w-4 h-4" />}
                    </button>
                  }
                />
              </Field>
            </div>

            {/* Row 3: Role */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <Field label="Role" required>
                <GlassSelect value={role} onChange={(e) => setRole(e.target.value)} required>
                  <option value="" disabled>Select the Role</option>
                  {roles.map((r) => (
                    <option key={r.name} value={r.name} className="bg-slate-900 text-slate-100">
                      {r.name}
                    </option>
                  ))}
                </GlassSelect>
              </Field>
              <div />
            </div>

            {submitError && (
              <p className="text-sm text-rose-400">{submitError}</p>
            )}

            <div className="flex items-center gap-3 pt-2">
              <button
                type="submit"
                disabled={!canSubmit}
                className={
                  "px-5 py-2 rounded-lg text-sm font-semibold transition-all " +
                  (canSubmit
                    ? "bg-theme text-white shadow-lg shadow-sky-900/40 hover:bg-theme-dark"
                    : "bg-white/5 text-slate-400 cursor-not-allowed border border-white/10")
                }
              >
                {editing ? "Save" : "Create"}
              </button>
              <button
                type="button"
                onClick={onCancel}
                className="px-5 py-2 rounded-lg border border-white/20 bg-white/5 text-slate-100 text-sm font-medium hover:bg-white/10"
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}

/* ─── building blocks ───────────────────────────────────────────────────── */

function Field({ label, required, hint, error, children }) {
  return (
    <label className="block">
      <span className="text-sm font-medium text-slate-300">
        {label}
        {required && <span className="ml-0.5 text-rose-400">*</span>}
      </span>
      <div className="mt-1.5">{children}</div>
      {error ? (
        <span className="mt-1 block text-xs text-rose-400">{error}</span>
      ) : hint ? (
        <span className="mt-1 block text-xs text-slate-400">{hint}</span>
      ) : null}
    </label>
  );
}

function GlassInput({ trailing, invalid, className = "", ...props }) {
  return (
    <div
      className={
        "flex items-center rounded-lg border bg-white/5 backdrop-blur-sm transition " +
        (invalid
          ? "border-rose-500/60 focus-within:border-rose-400"
          : "border-white/10 focus-within:border-sky-400/60 focus-within:ring-1 focus-within:ring-sky-400/40")
      }
    >
      <input
        {...props}
        className={
          "w-full bg-transparent px-3 py-2.5 text-sm text-white placeholder-slate-500 outline-none " +
          className
        }
      />
      {trailing && <div className="pr-2">{trailing}</div>}
    </div>
  );
}

function GlassSelect({ children, ...props }) {
  return (
    <div className="relative">
      <select
        {...props}
        className="w-full appearance-none rounded-lg border border-white/10 bg-white/5 backdrop-blur-sm px-3 py-2.5 pr-9 text-sm text-white placeholder-slate-500 outline-none
                   focus:border-sky-400/60 focus:ring-1 focus:ring-sky-400/40"
      >
        {children}
      </select>
      <HiChevronDown className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-300" />
    </div>
  );
}
