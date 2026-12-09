/**
 * PHARMAVITA / CLINICALRX - QUẢN LÝ TÀI LIỆU PDF ĐÍNH KÈM (INDEXEDDB & GITHUB REPO STORAGE)
 * Bệnh viện Đa khoa tỉnh Hưng Yên
 * Tích hợp lưu trữ vĩnh viễn trong kho GitHub (assets/pdfs/) và bộ nhớ IndexedDB
 */

import { STATIC_PDF_CATALOG, findStaticPdfMatch } from "./staticPdfs.js?v=20261209_v58_add_piperacillin_monograph";

const DB_NAME = "ClinicalRx_PDF_Store_v1";
const DB_VERSION = 1;
const STORE_NAME = "drug_pdfs";

let dbInstance = null;

export function openPDFDatabase() {
  if (dbInstance) return Promise.resolve(dbInstance);

  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
        store.createIndex("drugId", "drugId", { unique: false });
      }
    };

    req.onsuccess = (e) => {
      dbInstance = e.target.result;
      resolve(dbInstance);
    };

    req.onerror = (e) => {
      console.error("Lỗi khởi tạo IndexedDB cho PDF:", e);
      reject(req.error);
    };
  });
}

export async function savePdfAttachment(attachment) {
  // attachment: { id, drugId, title, fileName, fileSize, fileType, dataUrl, uploadedAt }
  const db = await openPDFDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const req = store.put(attachment);

    req.onsuccess = () => resolve(attachment);
    req.onerror = () => reject(req.error);
  });
}

function resolveValidFileUrl(att) {
  if (!att) return null;
  const staticMatch = findStaticPdfMatch(att, att.drugId);
  if (staticMatch && staticMatch.fileUrl) {
    return encodeURI(staticMatch.fileUrl);
  }
  if (att.fileUrl && !String(att.fileUrl).includes("supabase.co")) {
    return encodeURI(att.fileUrl);
  }
  return null;
}

async function checkReachableCloudUrl(url) {
  if (!url) return false;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3500);
    const res = await fetch(url, { method: "HEAD", signal: ctrl.signal });
    clearTimeout(timer);
    return res.ok;
  } catch (e) {
    return false;
  }
}

export async function getPdfAttachmentById(id) {
  // 1. Kiểm tra trong danh mục tài liệu lưu trữ cố định trên GitHub
  const staticAtt = findStaticPdfMatch(id);
  if (staticAtt) return staticAtt;

  // 2. Kiểm tra trong danh mục thuốc hiện hành (bao gồm thuốc đồng bộ từ Cloud/localStorage)
  let fallbackMeta = null;
  if (typeof window !== "undefined" && window.getActiveDrugsDatabase) {
    try {
      const drugs = window.getActiveDrugsDatabase();
      for (const d of drugs) {
        if (Array.isArray(d.attachments)) {
          const found = d.attachments.find(a => a.id === id || a.fileName === id);
          if (found) {
            const mapped = findStaticPdfMatch(found, d.id);
            if (mapped) return mapped;
            if (found.dataUrl || (found.fileUrl && !String(found.fileUrl).includes("supabase.co"))) {
              return found;
            }
            fallbackMeta = { ...found, drugId: d.id };
            break;
          }
        }
      }
    } catch (e) {}
  }

  // 3. Kiểm tra trong cơ sở dữ liệu IndexedDB của trình duyệt (lưu bản gốc khi fileUrl bị rỗng hoặc Supabase ngủ đông)
  try {
    const db = await openPDFDatabase();
    const dbAtt = await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(id);

      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
    if (dbAtt) {
      const mapped = findStaticPdfMatch(dbAtt, dbAtt.drugId || fallbackMeta?.drugId);
      if (mapped) return mapped;
      return dbAtt;
    }
  } catch (err) {
    console.error("Lỗi đọc PDF từ IndexedDB:", err);
  }

  return fallbackMeta;
}

export async function getPdfAttachmentsByDrugId(drugId) {
  const staticList = STATIC_PDF_CATALOG.filter(a => a.drugId === drugId);
  try {
    const db = await openPDFDatabase();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const index = store.index("drugId");
      const req = index.getAll(drugId);

      req.onsuccess = () => {
        const localList = req.result || [];
        const combined = [...staticList];
        const existingFileNames = new Set(staticList.map(s => (s.fileName || "").toLowerCase()));
        localList.forEach(l => {
          if (!existingFileNames.has((l.fileName || "").toLowerCase())) {
            combined.push(l);
          }
        });
        resolve(combined);
      };
      req.onerror = () => resolve(staticList);
    });
  } catch (err) {
    return staticList;
  }
}

export async function deletePdfAttachmentById(id) {
  const db = await openPDFDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const req = store.delete(id);

    req.onsuccess = () => resolve(true);
    req.onerror = () => reject(req.error);
  });
}

export function dataUrlToBlob(dataUrl) {
  try {
    const parts = dataUrl.split(";base64,");
    const contentType = parts[0].split(":")[1] || "application/pdf";
    const raw = atob(parts[1]);
    const rawLength = raw.length;
    const uInt8Array = new Uint8Array(rawLength);
    for (let i = 0; i < rawLength; ++i) {
      uInt8Array[i] = raw.charCodeAt(i);
    }
    return new Blob([uInt8Array], { type: contentType });
  } catch (err) {
    console.error("Lỗi chuyển đổi DataURL sang Blob:", err);
    return null;
  }
}

export async function getPdfBlobUrl(attachmentOrId) {
  let att = attachmentOrId;
  if (typeof attachmentOrId === "string") {
    att = await getPdfAttachmentById(attachmentOrId);
  }

  if (!att) return null;

  // 1. File lưu trong GitHub (assets/pdfs/...) hoặc link URL hợp lệ
  const validUrl = resolveValidFileUrl(att);
  if (validUrl) {
    return validUrl;
  }

  // 2. File lưu dạng Base64 trong IndexedDB
  if (att.dataUrl) {
    const blob = dataUrlToBlob(att.dataUrl);
    if (blob) {
      return URL.createObjectURL(blob);
    }
  }

  // 3. Kiểm tra fallback nếu là link Supabase cũ còn hoạt động
  const cloudUrl = att.staleCloudUrl || (att.fileUrl && String(att.fileUrl).includes("supabase.co") ? att.fileUrl : "");
  if (cloudUrl && await checkReachableCloudUrl(cloudUrl)) {
    return encodeURI(cloudUrl);
  }

  return null;
}

export async function downloadPdfAttachment(pdfId, fallbackName = "document.pdf") {
  const att = await getPdfAttachmentById(pdfId);
  if (!att) {
    alert("Không tìm thấy tài liệu PDF trong cơ sở dữ liệu!");
    return;
  }

  // Tải file trực tiếp từ GitHub repo hoặc link hợp lệ
  const validUrl = resolveValidFileUrl(att);
  if (validUrl) {
    const a = document.createElement("a");
    a.href = validUrl;
    a.download = att.fileName || fallbackName;
    a.target = "_blank";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    return;
  }

  let downloadUrl = null;
  let isBlob = false;

  if (att.dataUrl) {
    const blob = dataUrlToBlob(att.dataUrl);
    if (blob) {
      downloadUrl = URL.createObjectURL(blob);
      isBlob = true;
    }
  }

  if (!downloadUrl) {
    const cloudUrl = att.staleCloudUrl || (att.fileUrl && String(att.fileUrl).includes("supabase.co") ? att.fileUrl : "");
    if (cloudUrl && await checkReachableCloudUrl(cloudUrl)) {
      downloadUrl = encodeURI(cloudUrl);
    }
  }

  if (!downloadUrl) {
    alert("Tài liệu này trước đây lưu trên máy chủ Supabase (hiện đang tạm ngưng) và chưa có bản sao trong bộ nhớ cục bộ hoặc kho GitHub.");
    return;
  }

  const a = document.createElement("a");
  a.href = downloadUrl;
  a.download = att.fileName || fallbackName;
  if (!isBlob) a.target = "_blank";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);

  if (isBlob) {
    setTimeout(() => URL.revokeObjectURL(downloadUrl), 5000);
  }
}

export function openPdfInNewWindow(pdfId) {
  // 1. Kiểm tra tức thì trong danh mục tài liệu tĩnh để mở đồng bộ, không bị trình duyệt chặn pop-up
  const staticAtt = findStaticPdfMatch(pdfId);
  if (staticAtt && staticAtt.fileUrl) {
    const win = window.open(encodeURI(staticAtt.fileUrl), "_blank", "noopener,noreferrer");
    if (win) {
      win.focus();
      return;
    }
  }

  // 2. Kiểm tra đồng bộ trong danh mục thuốc hiện hành xem có ánh xạ về static PDF không
  if (typeof window !== "undefined" && window.getActiveDrugsDatabase) {
    try {
      const drugs = window.getActiveDrugsDatabase();
      for (const d of drugs) {
        if (Array.isArray(d.attachments)) {
          const found = d.attachments.find(a => a.id === pdfId || a.fileName === pdfId);
          if (found) {
            const validUrl = resolveValidFileUrl({ ...found, drugId: d.id });
            if (validUrl) {
              const win = window.open(validUrl, "_blank", "noopener,noreferrer");
              if (win) {
                win.focus();
                return;
              }
            }
          }
        }
      }
    } catch (e) {}
  }

  // 3. Nếu không phải static, tiếp tục đọc cơ sở dữ liệu IndexedDB / cloud fallback
  getPdfAttachmentById(pdfId).then(async (att) => {
    if (!att) {
      alert("Không tìm thấy tài liệu PDF trong cơ sở dữ liệu!");
      return;
    }

    const validUrl = resolveValidFileUrl(att);
    if (validUrl) {
      const win = window.open(validUrl, "_blank", "noopener,noreferrer");
      if (win) win.focus();
      return;
    }

    if (att.dataUrl) {
      const blob = dataUrlToBlob(att.dataUrl);
      if (blob) {
        const blobUrl = URL.createObjectURL(blob);
        const win = window.open(blobUrl, "_blank");
        if (win) win.focus();
        return;
      }
    }

    const cloudUrl = att.staleCloudUrl || (att.fileUrl && String(att.fileUrl).includes("supabase.co") ? att.fileUrl : "");
    if (cloudUrl && await checkReachableCloudUrl(cloudUrl)) {
      const win = window.open(encodeURI(cloudUrl), "_blank", "noopener,noreferrer");
      if (win) win.focus();
      return;
    }

    alert("Tài liệu này trước đây lưu trên máy chủ Supabase (hiện đang tạm ngưng) và chưa có bản sao trên GitHub.");
  }).catch(err => {
    console.error("Lỗi khi mở PDF:", err);
    alert("Có lỗi xảy ra khi mở tài liệu PDF!");
  });
}

export function formatFileSize(bytes) {
  if (!bytes || bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + " " + sizes[i];
}

if (typeof window !== "undefined") {
  window.getPdfAttachmentById = getPdfAttachmentById;
  window.getPdfBlobUrl = getPdfBlobUrl;
  window.downloadPdfAttachment = downloadPdfAttachment;
  window.openPdfInNewWindow = openPdfInNewWindow;
}
