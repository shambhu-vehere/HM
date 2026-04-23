import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { HiEye, HiEyeSlash } from "react-icons/hi2";
import loginimage from "./../assets/loginimage.jpg";
import { useApiBaseUrl } from "../contexts/ApiConfigContext";

// Translate a thrown fetch error into a message that actually tells the user
// (and us) what went wrong, instead of collapsing every failure into the old
// useless "Login failed. Please try again." line.
function describeNetworkFailure(targetUrl) {
  try {
    const parsed = new URL(targetUrl);
    const pageProto =
      typeof window !== "undefined" && window.location?.protocol
        ? window.location.protocol
        : "http:";
    if (pageProto === "https:" && parsed.protocol === "http:") {
      return (
        `Cannot reach the API at ${targetUrl} from an https:// page ` +
        `(mixed-content block). Open the UI over http:// instead, or disable ` +
        `gui.https in config.yml for dev.`
      );
    }
    return (
      `Could not reach the backend at ${targetUrl}. ` +
      `Make sure the "Backend" window is running and port ${parsed.port || "7777"} ` +
      `is not blocked by a firewall.`
    );
  } catch {
    return "Could not reach the backend. Make sure the Backend window is running.";
  }
}

const Login = () => {
  const apiBaseUrl = useApiBaseUrl();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();

  const handleLogin = async (e) => {
    e.preventDefault();
    setError("");
    if (!username || !password) {
      setError("Please enter both username and password.");
      return;
    }
    setBusy(true);
    const loginUrl = `${apiBaseUrl}/login`;
    try {
      const res = await fetch(loginUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        localStorage.setItem(
          "currentUser",
          JSON.stringify({ username: data.user?.username || username })
        );
        navigate("/dashboard");
        return;
      }
      if (res.status === 401) {
        setError(data.error || "Invalid username or password.");
      } else if (res.status === 400) {
        setError(data.error || "Please enter both username and password.");
      } else {
        setError(
          data.error ||
            `Login failed (HTTP ${res.status}). Check the Backend window for details.`
        );
      }
    } catch (err) {
      // fetch() only throws for hard network failures (DNS, refused,
      // CORS rejection, mixed-content block). Surface the real reason so
      // the user isn't left guessing why login "failed".
      setError(describeNetworkFailure(loginUrl));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-gray-100 dark:bg-gray-900 flex justify-center items-center h-screen">
      {/* Left: Image */}
      <div className="w-1/2 h-screen hidden lg:block">
        <img
          src={loginimage}
          alt="Placeholder Image"
          className="object-cover w-full h-full"
        />
      </div>

      {/* Right: Login Form */}
      <div className="lg:p-36 md:p-52 sm:20 p-8 w-full lg:w-1/2">
        <h1 className="text-4xl font-bold mb-4 text-gray-900 dark:text-white">Welcome to Vehere</h1>
        {error && <p className="mb-3 text-sm text-red-600 dark:text-red-400">{error}</p>}
        <form onSubmit={handleLogin}>
          {/* Username: label inside field */}
          <div className="mb-4 relative">
            <input
              type="text"
              id="username"
              name="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder=" "
              className="peer w-full border border-gray-300 dark:border-gray-600 rounded-md py-3 px-3 pt-5 focus:outline-none focus:border-blue-500 bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
              autoComplete="off"
            />
            <label
              htmlFor="username"
              className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 dark:text-gray-400 transition-all duration-200 pointer-events-none peer-focus:top-3 peer-focus:translate-y-0 peer-focus:text-xs peer-focus:text-blue-500 peer-[:not(:placeholder-shown)]:top-3 peer-[:not(:placeholder-shown)]:translate-y-0 peer-[:not(:placeholder-shown)]:text-xs"
            >
              Username
            </label>
          </div>
          {/* Password: label inside field + eye toggle */}
          <div className="mb-4 relative">
            <input
              type={showPassword ? "text" : "password"}
              id="password"
              name="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder=" "
              className="peer w-full border border-gray-300 dark:border-gray-600 rounded-md py-3 pl-3 pr-10 pt-5 focus:outline-none focus:border-blue-500 bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
              autoComplete="off"
            />
            <label
              htmlFor="password"
              className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 dark:text-gray-400 transition-all duration-200 pointer-events-none peer-focus:top-3 peer-focus:translate-y-0 peer-focus:text-xs peer-focus:text-blue-500 peer-[:not(:placeholder-shown)]:top-3 peer-[:not(:placeholder-shown)]:translate-y-0 peer-[:not(:placeholder-shown)]:text-xs"
            >
              Password
            </label>
            <button
              type="button"
              onClick={() => setShowPassword((p) => !p)}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 p-1 rounded"
              title={showPassword ? "Hide password" : "Show password"}
              aria-label={showPassword ? "Hide password" : "Show password"}
            >
              {showPassword ? <HiEyeSlash className="w-5 h-5" /> : <HiEye className="w-5 h-5" />}
            </button>
          </div>
          {/* Login Button */}
          <button
            type="submit"
            disabled={busy}
            className="bg-blue-500 hover:bg-blue-600 disabled:bg-blue-300 disabled:cursor-not-allowed text-white font-semibold rounded-md py-2 px-4 w-full"
          >
            {busy ? "Signing in..." : "Login"}
          </button>
        </form>
      </div>
    </div>
  );
};

export default Login;
