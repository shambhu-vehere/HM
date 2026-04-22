import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  HiCamera,
  HiCheckCircle,
  HiEye,
  HiEyeSlash,
  HiInformationCircle,
  HiKey,
  HiShieldCheck,
  HiTrash,
  HiUser,
  HiUserCircle,
  HiXMark,
} from "react-icons/hi2";
import { FEATURES, FEATURES_BY_CATEGORY } from "../constants/rbacFeatures";

/**
 * Profile Settings — a tabbed, glass-styled self-service panel that exposes
 * everything the signed-in user can manage on their own account:
 *
 *   • Profile         — avatar upload, display name, username (read-only)
 *   • Role & Access   — read-only view of assigned role + permission matrix
 *   • Password        — verified password change
 *
 * Admin-only concerns (changing someone else's role, creating users, etc.)
 * remain gated behind the Users management screen. This modal never lets the
 * user modify their own role or username; the backend enforces the same.
 */

const TABS = [
  { id: "profile", label: "Profile", icon: HiUser },
  { id: "access", label: "Role & Permissions", icon: HiShieldCheck },
  { id: "password", label: "Change Password", icon: HiKey },
];

export default function ProfileSettingsModal({
  username,
  apiBaseUrl,
  onClose,
  onProfileUpdated,
}) {
  const [tab, setTab] = useState("profile");
  const [profile, setProfile] = useState(null);
  const [loadError, setLoadError] = useState("");

  // Fetch the full profile (with role + permissions) on open so every tab
  // has a single source of truth.
  const reload = useCallback(async () => {
    setLoadError("");
    try {
      const res = await fetch(
        `${apiBaseUrl}/users/me?user=${encodeURIComponent(username)}`,
        { headers: { "X-Audit-User": username } }
      );
      if (!res.ok) throw new Error("Failed to load profile");
      const data = await res.json();
      setProfile(data);
    } catch (err) {
      setLoadError(err.message || "Failed to load profile");
    }
  }, [apiBaseUrl, username]);

  useEffect(() => {
    reload();
  }, [reload]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-slate-950/70 backdrop-blur-sm"
        onClick={onClose}
      />

      <div
        className="relative w-full max-w-3xl h-[640px] max-h-[90vh] flex flex-col
                   rounded-xl border border-white/10 shadow-2xl
                   bg-slate-900/70 backdrop-blur-xl text-slate-100
                   before:absolute before:inset-0 before:rounded-xl before:pointer-events-none
                   before:bg-gradient-to-b before:from-white/10 before:to-transparent"
      >
        <div className="relative flex flex-col flex-1 min-h-0">
          {/* Title bar */}
          <div className="flex items-center justify-between px-6 pt-5 shrink-0">
            <div className="flex items-center gap-3">
              <Avatar src={profile?.profilePicture} name={profile?.profileName || username} size={40} />
              <div>
                <h2 className="text-xl font-semibold tracking-tight text-white">
                  Profile Settings
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Signed in as{" "}
                  <span className="font-medium text-slate-200">{username}</span>
                  {profile?.role ? (
                    <>
                      {" • "}
                      <span className="text-slate-300">{profile.role}</span>
                    </>
                  ) : null}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded text-slate-300 hover:text-white hover:bg-white/10"
              aria-label="Close"
            >
              <HiXMark className="w-5 h-5" />
            </button>
          </div>

          {/* Tab bar */}
          <div className="mt-4 px-6 border-b border-white/10 shrink-0">
            <div className="flex gap-1">
              {TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={
                    "flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-t-lg transition-colors " +
                    (tab === t.id
                      ? "bg-white/10 text-white border border-white/10 border-b-transparent"
                      : "text-slate-400 hover:text-slate-100 hover:bg-white/5")
                  }
                >
                  <t.icon className="w-4 h-4" />
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          {/* Content — fills the remaining space; inner scroll when content
              overflows so the modal itself never changes size between tabs.
              `scrollbar-glass` keeps the scrollbar track transparent so it
              blends with the glass panel background. */}
          <div className="flex-1 min-h-0 overflow-y-auto scrollbar-glass p-6">
            {loadError ? (
              <p className="text-sm text-rose-400">{loadError}</p>
            ) : !profile ? (
              <p className="text-sm text-slate-400">Loading profile…</p>
            ) : tab === "profile" ? (
              <ProfileTab
                profile={profile}
                apiBaseUrl={apiBaseUrl}
                username={username}
                onSaved={(updated) => {
                  setProfile((p) => ({ ...p, ...updated }));
                  onProfileUpdated?.(updated);
                }}
              />
            ) : tab === "access" ? (
              <AccessTab profile={profile} />
            ) : (
              <PasswordTab
                apiBaseUrl={apiBaseUrl}
                username={username}
                onSuccess={() => {
                  // Close shortly after a successful password change so the
                  // user isn't left staring at a stale form.
                  setTimeout(() => onClose?.(), 1200);
                }}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ─── Profile tab: avatar + name ─────────────────────────────────────────── */

/** Maximum rendered dimension for the stored avatar (keeps ES docs small). */
const AVATAR_MAX_DIMENSION = 256;

function ProfileTab({ profile, apiBaseUrl, username, onSaved }) {
  const [profileName, setProfileName] = useState(profile.profileName || "");
  const [profilePicture, setProfilePicture] = useState(profile.profilePicture || "");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  const fileRef = useRef(null);

  const dirty =
    profileName !== (profile.profileName || "") ||
    profilePicture !== (profile.profilePicture || "");

  const pickFile = () => fileRef.current?.click();

  const handleFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-selecting the same file
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setError("Please choose an image file");
      return;
    }
    setError("");
    try {
      const resized = await resizeImage(file, AVATAR_MAX_DIMENSION);
      setProfilePicture(resized);
      setSuccess(false);
    } catch (err) {
      setError(err.message || "Could not read image");
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!dirty || submitting) return;
    setSubmitting(true);
    setError("");
    try {
      const res = await fetch(`${apiBaseUrl}/users/me/profile`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          "X-Audit-User": username,
        },
        body: JSON.stringify({ profileName, profilePicture }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Failed to update profile");
      }
      setSuccess(true);
      onSaved?.({ profileName, profilePicture });
    } catch (err) {
      setError(err.message || "Failed to update profile");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {/* Avatar */}
      <div className="flex items-center gap-6">
        <Avatar src={profilePicture} name={profileName || username} size={96} />
        <div className="flex flex-col gap-2">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={pickFile}
              className="inline-flex items-center gap-2 rounded-lg border border-white/20 bg-white/5 px-3 py-1.5 text-sm text-slate-100 hover:bg-white/10"
            >
              <HiCamera className="w-4 h-4" />
              {profilePicture ? "Change Picture" : "Upload Picture"}
            </button>
            {profilePicture && (
              <button
                type="button"
                onClick={() => setProfilePicture("")}
                className="inline-flex items-center gap-2 rounded-lg border border-white/20 bg-white/5 px-3 py-1.5 text-sm text-slate-300 hover:bg-white/10"
              >
                <HiTrash className="w-4 h-4" /> Remove
              </button>
            )}
          </div>
          <p className="text-xs text-slate-400">
            PNG or JPG, scaled to {AVATAR_MAX_DIMENSION}×{AVATAR_MAX_DIMENSION}px on upload.
          </p>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            onChange={handleFile}
            className="hidden"
          />
        </div>
      </div>

      {/* Username (read-only) + Profile name */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <Field label="User Name" hint="Username is managed by your administrator.">
          <GlassInput value={username} disabled readOnly />
        </Field>
        <Field label="Profile Name">
          <GlassInput
            value={profileName}
            onChange={(e) => {
              setProfileName(e.target.value);
              setSuccess(false);
            }}
            placeholder="Enter your display name"
            maxLength={80}
          />
        </Field>
      </div>

      {error && <p className="text-sm text-rose-400">{error}</p>}
      {success && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200">
          <HiCheckCircle className="w-5 h-5 text-emerald-400" /> Profile updated.
        </div>
      )}

      <div className="flex items-center gap-3 pt-2">
        <button
          type="submit"
          disabled={!dirty || submitting}
          className={
            "px-5 py-2 rounded-lg text-sm font-semibold transition-all " +
            (dirty && !submitting
              ? "bg-theme text-white shadow-lg shadow-sky-900/40 hover:bg-theme-dark"
              : "bg-white/5 text-slate-400 cursor-not-allowed border border-white/10")
          }
        >
          {submitting ? "Saving..." : "Save Changes"}
        </button>
      </div>
    </form>
  );
}

/* ─── Role & Permissions tab (read-only) ─────────────────────────────────── */

function AccessTab({ profile }) {
  // Admin is a built-in role with implicit full access; surface that clearly
  // even though the stored permission matrix may be sparse.
  const isAdmin = String(profile.role || "").toLowerCase() === "admin";
  const perms = profile.permissions || {};

  const can = (featureId, action) => {
    if (isAdmin) return true;
    const p = perms[featureId];
    if (!p) return false;
    if (action === "manage") return Boolean(p.manage);
    return Boolean(p.view) || Boolean(p.manage);
  };

  const viewCount = useMemo(
    () => FEATURES.filter((f) => can(f.id, "view")).length,
    // `can` depends only on `isAdmin` + `perms`, both already deps of this
    // component's render — safe to ignore exhaustive-deps here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isAdmin, perms]
  );
  const manageCount = useMemo(
    () => FEATURES.filter((f) => can(f.id, "manage")).length,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isAdmin, perms]
  );

  return (
    <div className="space-y-5">
      {/* Role summary */}
      <div className="rounded-lg border border-white/10 bg-white/5 p-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs uppercase tracking-wide text-slate-400">Assigned Role</p>
            <p className="mt-1 text-lg font-semibold text-white">
              {profile.role || "—"}
              {profile.isSystemRole && (
                <span className="ml-2 inline-flex items-center rounded-full border border-sky-400/40 bg-sky-400/10 px-2 py-0.5 text-[10px] font-medium uppercase text-sky-200">
                  system
                </span>
              )}
            </p>
            {profile.roleDescription && (
              <p className="mt-1 text-sm text-slate-300">{profile.roleDescription}</p>
            )}
          </div>
          <div className="grid grid-cols-2 gap-4 text-right">
            <div>
              <p className="text-xs text-slate-400">View</p>
              <p className="text-lg font-semibold text-white">
                {isAdmin ? FEATURES.length : viewCount}
                <span className="text-sm font-normal text-slate-400">/{FEATURES.length}</span>
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-400">Manage</p>
              <p className="text-lg font-semibold text-white">
                {isAdmin ? FEATURES.length : manageCount}
                <span className="text-sm font-normal text-slate-400">/{FEATURES.length}</span>
              </p>
            </div>
          </div>
        </div>
        <div className="mt-3 flex items-start gap-2 text-xs text-slate-400">
          <HiInformationCircle className="mt-0.5 w-4 h-4 shrink-0" />
          <p>
            These permissions are assigned by your administrator. Contact them if you need
            access to additional features.
          </p>
        </div>
      </div>

      {/* Permission matrix */}
      <div className="rounded-lg border border-white/10 overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-white/5 text-slate-300">
            <tr>
              <th className="py-2 px-3 text-left font-medium">Feature</th>
              <th className="py-2 px-3 text-center font-medium w-24">View</th>
              <th className="py-2 px-3 text-center font-medium w-24">Manage</th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(FEATURES_BY_CATEGORY).map(([category, items]) => (
              <FragmentRows key={category} category={category} items={items} can={can} />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function FragmentRows({ category, items, can }) {
  return (
    <>
      <tr className="bg-white/5">
        <td
          colSpan={3}
          className="py-1.5 px-3 text-xs uppercase tracking-wide text-slate-400"
        >
          {category}
        </td>
      </tr>
      {items.map((f) => (
        <tr key={f.id} className="border-t border-white/5">
          <td className="py-2 px-3 text-slate-100">{f.label}</td>
          <td className="py-2 px-3 text-center">
            <PermDot on={can(f.id, "view")} />
          </td>
          <td className="py-2 px-3 text-center">
            <PermDot on={can(f.id, "manage")} />
          </td>
        </tr>
      ))}
    </>
  );
}

function PermDot({ on }) {
  return (
    <span
      className={
        "inline-block w-2.5 h-2.5 rounded-full " +
        (on ? "bg-emerald-400 shadow-[0_0_0_3px_rgba(52,211,153,0.15)]" : "bg-slate-600")
      }
      title={on ? "Allowed" : "Not allowed"}
    />
  );
}

/* ─── Password tab (verified change) ─────────────────────────────────────── */

function PasswordTab({ apiBaseUrl, username, onSuccess }) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);

  const passwordMismatch =
    (newPassword || confirmPassword) && newPassword !== confirmPassword;
  const sameAsCurrent =
    currentPassword.length > 0 &&
    newPassword.length > 0 &&
    currentPassword === newPassword;

  const canSubmit =
    !submitting &&
    !success &&
    currentPassword &&
    newPassword &&
    confirmPassword &&
    !passwordMismatch &&
    !sameAsCurrent;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!canSubmit) return;
    setError("");
    setSubmitting(true);
    try {
      const res = await fetch(`${apiBaseUrl}/users/me/change-password`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Audit-User": username,
        },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Failed to change password");
      }
      setSuccess(true);
      onSuccess?.();
    } catch (err) {
      setError(err.message || "Failed to change password");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      <div className="flex items-start gap-3 rounded-lg border border-sky-500/30 bg-sky-500/10 px-4 py-3 text-sm text-sky-200">
        <HiInformationCircle className="mt-0.5 w-5 h-5 text-sky-400 shrink-0" />
        <p className="flex-1 leading-relaxed">
          Keep your account secure by updating your password regularly. Your new
          password must be different from the current one.
        </p>
      </div>

      <Field label="Current Password" required>
        <GlassInput
          type={showCurrent ? "text" : "password"}
          value={currentPassword}
          onChange={(e) => setCurrentPassword(e.target.value)}
          placeholder="Enter Current Password"
          autoComplete="current-password"
          autoFocus
          required
          trailing={
            <EyeToggle
              visible={showCurrent}
              onToggle={() => setShowCurrent((s) => !s)}
              label="Toggle current password"
            />
          }
        />
      </Field>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <Field
          label="New Password"
          required
          error={sameAsCurrent ? "Must differ from current password" : null}
        >
          <GlassInput
            type={showNew ? "text" : "password"}
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder="Enter New Password"
            autoComplete="new-password"
            required
            invalid={Boolean(sameAsCurrent)}
            trailing={
              <EyeToggle
                visible={showNew}
                onToggle={() => setShowNew((s) => !s)}
                label="Toggle new password"
              />
            }
          />
        </Field>
        <Field
          label="Confirm New Password"
          required
          error={passwordMismatch ? "Passwords do not match" : null}
        >
          <GlassInput
            type={showConfirm ? "text" : "password"}
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder="Confirm New Password"
            autoComplete="new-password"
            required
            invalid={Boolean(passwordMismatch)}
            trailing={
              <EyeToggle
                visible={showConfirm}
                onToggle={() => setShowConfirm((s) => !s)}
                label="Toggle confirm password"
              />
            }
          />
        </Field>
      </div>

      {error && <p className="text-sm text-rose-400">{error}</p>}
      {success && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200">
          <HiCheckCircle className="w-5 h-5 text-emerald-400" /> Password updated successfully.
        </div>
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
          {submitting ? "Updating..." : "Update Password"}
        </button>
      </div>
    </form>
  );
}

/* ─── shared bits ────────────────────────────────────────────────────────── */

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
          "w-full bg-transparent px-3 py-2.5 text-sm text-white placeholder-slate-500 outline-none disabled:text-slate-400 " +
          className
        }
      />
      {trailing && <div className="pr-2">{trailing}</div>}
    </div>
  );
}

function EyeToggle({ visible, onToggle, label }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className="p-1 text-slate-300 hover:text-white"
      aria-label={label}
      tabIndex={-1}
    >
      {visible ? <HiEyeSlash className="w-4 h-4" /> : <HiEye className="w-4 h-4" />}
    </button>
  );
}

/**
 * Circular avatar that renders the uploaded picture when available and
 * falls back to the user's initials otherwise.
 */
function Avatar({ src, name, size = 40 }) {
  const initials = useMemo(() => {
    const parts = String(name || "")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (parts.length === 0) return "";
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }, [name]);

  const style = { width: size, height: size };
  if (src) {
    return (
      <img
        src={src}
        alt=""
        style={style}
        className="rounded-full object-cover border border-white/10 shadow-lg shadow-slate-900/40"
      />
    );
  }
  return (
    <div
      style={style}
      className="flex items-center justify-center rounded-full border border-white/10 bg-gradient-to-br from-sky-500/40 to-indigo-500/40 text-white font-semibold"
    >
      {initials || <HiUserCircle className="w-2/3 h-2/3 opacity-80" />}
    </div>
  );
}

/**
 * Downscale an image file to fit within `maxDim` on its longest edge and
 * return a JPEG data URL. Keeping the output small (~80-120 KB) lets us
 * store the avatar directly inside the user document.
 */
async function resizeImage(file, maxDim) {
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Could not read image"));
    reader.readAsDataURL(file);
  });
  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("Could not decode image"));
    el.src = dataUrl;
  });
  const longest = Math.max(img.width, img.height);
  const scale = longest > maxDim ? maxDim / longest : 1;
  const w = Math.round(img.width * scale);
  const h = Math.round(img.height * scale);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0, w, h);
  return canvas.toDataURL("image/jpeg", 0.9);
}
