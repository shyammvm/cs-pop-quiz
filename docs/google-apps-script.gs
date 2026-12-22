// Paste this into your Google Sheet: Extensions -> Apps Script
// 1. Set your own SECRET_TOKEN below (or leave "" to allow anyone with the URL).
// 2. Deploy -> New deployment -> Web app
//    - Execute as: Me
//    - Who has access: Anyone
// 3. Copy the Web App URL into CS Pop Quiz -> Sync Settings (⇄).

const SECRET_TOKEN = "change-me-to-a-secret-passcode";

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function getOrCreateSheet(ss, name, headers) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    if (headers && headers.length) {
      sheet.appendRow(headers);
    }
  }
  return sheet;
}

function findUserRow(sheet, userId) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return -1;
  const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) {
    if (String(ids[i][0]).trim().toLowerCase() === userId.toLowerCase()) {
      return i + 2;
    }
  }
  return -1;
}

function doGet(e) {
  const token = (e && e.parameter && e.parameter.token) || "";
  if (SECRET_TOKEN && token !== SECRET_TOKEN) {
    return jsonResponse({ ok: false, error: "Unauthorized" });
  }

  const userId = ((e && e.parameter && e.parameter.userId) || "default").trim();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const stateSheet = getOrCreateSheet(ss, "State", ["User", "ProgressJSON", "UpdatedAt"]);
  const rowIdx = findUserRow(stateSheet, userId);

  if (rowIdx === -1) {
    return jsonResponse({ ok: true, progress: null });
  }

  const raw = stateSheet.getRange(rowIdx, 2).getValue();
  if (!raw) {
    return jsonResponse({ ok: true, progress: null });
  }

  try {
    return jsonResponse({ ok: true, progress: JSON.parse(raw) });
  } catch (err) {
    return jsonResponse({ ok: false, error: "Invalid stored JSON" });
  }
}

function doPost(e) {
  let payload;
  try {
    payload = JSON.parse(e.postData.contents);
  } catch (err) {
    return jsonResponse({ ok: false, error: "Invalid JSON body" });
  }

  if (SECRET_TOKEN && payload.token !== SECRET_TOKEN) {
    return jsonResponse({ ok: false, error: "Unauthorized" });
  }

  const userId = (payload.userId || "default").trim();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const stateSheet = getOrCreateSheet(ss, "State", ["User", "ProgressJSON", "UpdatedAt"]);

  if (payload.progress) {
    const rowIdx = findUserRow(stateSheet, userId);
    const nowIso = new Date().toISOString();
    const jsonStr = JSON.stringify(payload.progress);
    if (rowIdx === -1) {
      stateSheet.appendRow([userId, jsonStr, nowIso]);
    } else {
      stateSheet.getRange(rowIdx, 2, 1, 2).setValues([[jsonStr, nowIso]]);
    }
  }

  if (payload.session) {
    const historySheet = getOrCreateSheet(ss, "History", [
      "Timestamp",
      "User",
      "Quiz",
      "Correct",
      "Total",
      "Accuracy %",
      "Duration (s)"
    ]);
    const s = payload.session;
    historySheet.appendRow([
      s.date || new Date().toISOString(),
      userId,
      s.title || "Quiz",
      s.correct || 0,
      s.total || 0,
      s.pct || 0,
      s.durationSec || 0
    ]);
  }

  return jsonResponse({ ok: true, savedAt: new Date().toISOString() });
}
