/*
 * docx-preview ignores the fixed positions Word uses for tables, pictures and text boxes, so the
 * header parts overlap and the main table runs off the page. This puts each part where
 * LOA-Borrowers-Form.docx places it. Positions are in points from the page's top-left corner.
 * If that template's header or table position changes, update these numbers.
 */
const LEFT_MARGIN = 72;
const POSITIONS = {
  seal: { left: 62, top: 26.8 },
  isoLogo: { left: 349.3, top: 26.8 },
  schoolName: { left: 102.6, top: 26.8 },
  isoText: { left: 131, top: 55 },
  documentNumber: { left: 405.8, top: 33 },
  rule: { left: 41.9, top: 85.5, width: 528.2 },
  mainTable: { left: 31.6, top: 88.6 },
};

function place(element, { left, top }) {
  Object.assign(element.style, {
    position: "absolute", left: `${left}pt`, top: `${top}pt`, margin: "0", float: "none",
  });
}

export function placeBorrowerFormParts(container) {
  const page = container.querySelector("section.borrower-docx");
  const header = page?.querySelector(":scope > header");
  const article = page?.querySelector(":scope > article");
  const mainTable = article?.querySelector(":scope > table");
  if (!header || !mainTable) return false;

  const pictures = [...header.querySelectorAll("img")].map((image) => image.parentElement);
  const drawings = [...header.querySelectorAll("svg")];
  const tables = [...header.querySelectorAll(":scope > table")];
  // Another template: leave the library's own layout alone.
  if (pictures.length !== 2 || drawings.length !== 3 || !tables.length) return false;

  page.style.position = "relative";
  page.style.paddingTop = "0";
  Object.assign(header.style, { height: "0", minHeight: "0", margin: "0" });

  place(pictures[0], POSITIONS.seal);
  place(pictures[1], POSITIONS.isoLogo);
  place(drawings[0], POSITIONS.schoolName);
  place(drawings[1], POSITIONS.isoText);
  place(tables[0], POSITIONS.documentNumber);
  tables[0].querySelectorAll("td").forEach((cell) => { cell.style.padding = "0 5.4pt"; });
  // The template parks these older document numbers past the right edge, where Word never shows them.
  tables.slice(1).forEach((table) => { table.style.display = "none"; });

  const rule = page.ownerDocument.createElement("div");
  place(rule, POSITIONS.rule);
  rule.style.width = `${POSITIONS.rule.width}pt`;
  rule.style.borderTop = "1.5pt solid #000";
  drawings[2].replaceWith(rule);

  // The main table stays in the page flow so that long item names make the page grow.
  article.style.paddingTop = `${POSITIONS.mainTable.top}pt`;
  Object.assign(mainTable.style, {
    float: "none", margin: `0 0 0 ${POSITIONS.mainTable.left - LEFT_MARGIN}pt`,
  });
  return true;
}

// Shrinks the page to fit narrow screens. The print copy is taken from inside the container, so
// it always keeps the full size.
export function fitPreviewWidth(container) {
  const page = container.querySelector("section.borrower-docx");
  const frame = container.parentElement;
  if (!page || !frame) return;
  const style = getComputedStyle(frame);
  const available = frame.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const pageWidth = parseFloat(page.style.width) * (96 / 72);
  container.style.zoom = available > 0 && pageWidth > available ? available / pageWidth : 1;
}
