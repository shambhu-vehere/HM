import { useState } from "react";
import UsersTab from "./userManagement/UsersTab";
import RolesTab from "./userManagement/RolesTab";

/**
 * User Management — tabbed shell with Users and Roles, matching the
 * reference layout. "Users" is the default tab; the "Roles" tab exposes
 * the RBAC feature catalog and the permission matrix editor.
 */
export default function UserManagementPage() {
  const [tab, setTab] = useState("users");

  return (
    <div className="p-6 bg-gray-100 dark:bg-gray-900 min-h-full">
      {/* Tab header */}
      <div className="flex items-end border-b border-gray-300 dark:border-gray-600 mb-0">
        <TabButton id="users" current={tab} onClick={setTab}>Users</TabButton>
        <TabButton id="roles" current={tab} onClick={setTab}>Roles</TabButton>
      </div>

      {/* Section title strip (dark bar like the screenshot) */}
      <div className="bg-gray-200 dark:bg-gray-800 px-4 py-2 text-sm font-semibold text-gray-800 dark:text-gray-100 border border-gray-200 dark:border-gray-700 border-t-0">
        {tab === "users" ? "Users" : "Roles"}
      </div>

      <div className="mt-0">
        {tab === "users" ? <UsersTab /> : <RolesTab />}
      </div>
    </div>
  );
}

function TabButton({ id, current, onClick, children }) {
  const active = current === id;
  return (
    <button
      type="button"
      onClick={() => onClick(id)}
      className={
        "px-4 py-2 -mb-px text-sm font-medium border-b-2 transition-colors " +
        (active
          ? "border-theme text-theme"
          : "border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200")
      }
    >
      {children}
    </button>
  );
}
