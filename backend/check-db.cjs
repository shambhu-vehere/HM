const sqlite3 = require("sqlite3").verbose();
const db = new sqlite3.Database("./data/monitor.db");

const q = (sql) =>
  new Promise((resolve) => {
    db.all(sql, [], (err, rows) => resolve({ err, rows }));
  });

(async () => {
  console.log("tables:", (await q("SELECT name FROM sqlite_master WHERE type='table'")).rows);
  console.log("metrics count:", (await q("SELECT COUNT(*) c FROM metrics")).rows);
  console.log("alerts count:", (await q("SELECT COUNT(*) c FROM alerts")).rows);
  console.log("systems count:", (await q("SELECT COUNT(*) c FROM systems")).rows);
  console.log("recent alerts:", (await q("SELECT id,ts,type,message,severity FROM alerts ORDER BY id DESC LIMIT 5")).rows);
  db.close();
})();