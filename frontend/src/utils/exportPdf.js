import { jsPDF } from "jspdf";
import { autoTable } from "jspdf-autotable";
import html2canvas from "html2canvas";

const MAIN_CONTENT_ID = "main-content";

/**
 * Get the first table in the main content area (data grid).
 */
function getMainContentTable() {
  const el = document.getElementById(MAIN_CONTENT_ID);
  if (!el) return null;
  return el.querySelector("table");
}

/**
 * Extract table data (header + rows) from a DOM table.
 */
function tableToData(table) {
  const headers = [];
  const thead = table.querySelector("thead");
  if (thead) {
    const firstRow = thead.querySelector("tr");
    if (firstRow) {
      firstRow.querySelectorAll("th, td").forEach((cell) => {
        headers.push(cell.textContent?.trim() || "");
      });
    }
  }
  const rows = [];
  const tbody = table.querySelector("tbody");
  if (tbody) {
    tbody.querySelectorAll("tr").forEach((tr) => {
      const row = [];
      tr.querySelectorAll("td, th").forEach((cell) => {
        row.push(cell.textContent?.trim() || "");
      });
      if (row.length) rows.push(row);
    });
  }
  return { headers, rows };
}

/**
 * Export data grid (first table in main content) to PDF.
 */
function exportTableToPdf(pageTitle) {
  const table = getMainContentTable();
  if (!table) return false;
  const { headers, rows } = tableToData(table);
  if (headers.length === 0 && rows.length === 0) return false;

  const doc = new jsPDF({ orientation: headers.length > 6 ? "landscape" : "portrait" });
  doc.setFontSize(14);
  doc.text(pageTitle || "Export", 14, 15);
  doc.setFontSize(9);
  doc.text(`Generated: ${new Date().toISOString()}`, 14, 21);

  autoTable(doc, {
    startY: 26,
    head: [headers],
    body: rows,
    theme: "grid",
    headStyles: { fillColor: [14, 165, 233] },
    styles: { fontSize: 8 },
  });
  doc.save(`export-${pageTitle?.replace(/\s+/g, "-") || "page"}-${new Date().toISOString().slice(0, 10)}.pdf`);
  return true;
}

/**
 * Export full page (main content area) to PDF using html2canvas.
 * Single A4 page; image scaled to fit below header.
 */
function exportFullPageToPdf(pageTitle) {
  const el = document.getElementById(MAIN_CONTENT_ID);
  if (!el) return;

  html2canvas(el, {
    useCORS: true,
    scale: 2,
    logging: false,
    backgroundColor: "#f3f4f6",
  }).then((canvas) => {
    const imgData = canvas.toDataURL("image/png");
    const doc = new jsPDF("p", "mm", "a4");
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const margin = 14;
    const headerH = 18;
    const contentWidth = pageWidth - 2 * margin;
    const contentHeight = pageHeight - margin - headerH;
    const ratio = Math.min(contentWidth / canvas.width, contentHeight / canvas.height);
    const w = canvas.width * ratio;
    const h = canvas.height * ratio;
    doc.setFontSize(12);
    doc.text(pageTitle || "Export", margin, 10);
    doc.setFontSize(9);
    doc.text(`Generated: ${new Date().toISOString()}`, margin, 16);
    doc.addImage(imgData, "PNG", margin, headerH, w, h);
    doc.save(`export-${pageTitle?.replace(/\s+/g, "-") || "page"}-${new Date().toISOString().slice(0, 10)}.pdf`);
  });
}

/**
 * Global export: if page has a data grid (table), export that; otherwise export full page.
 */
export function exportPageToPdf(pageTitle) {
  const exported = exportTableToPdf(pageTitle);
  if (!exported) {
    exportFullPageToPdf(pageTitle);
  }
}

export { MAIN_CONTENT_ID };
