import {
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { recall, startKeeping } from "../../lib/pageCache";
import { supabase } from "../../lib/supabase";
import "./Borrowing.css";
import "./BorrowerFormPreview.css";
import { fitPreviewWidth, placeBorrowerFormParts } from "../../utils/borrowerFormLayout";
import "./BorrowRequestForm.css";
import { authenticatedFetch } from "../../lib/api";
import { useAuth } from "../../auth/useAuth";
import { inventoryTotals } from "../../utils/inventoryAvailability";
import { closureForSchedule } from "../../utils/closureEvents";
import { FaBoxOpen } from "react-icons/fa";

const DEFAULT_BORROWING_POLICY = Object.freeze({
  maxItemsPerRequest: 10,
  maxQuantityPerRequest: 10,
  leadTimeDays: 2,
});

function dateInManila() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());

  const value = Object.fromEntries(
    parts.map(({ type, value: part }) => [type, part])
  );

  return `${value.year}-${value.month}-${value.day}`;
}

// The first date the server accepts: today plus the required days of notice.
function earliestBorrowDate(leadTimeDays) {
  const date = new Date(`${dateInManila()}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + leadTimeDays);
  return date.toISOString().slice(0, 10);
}

function shortDate(value) {
  return new Date(`${value}T00:00:00Z`).toLocaleDateString("en-PH", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
  });
}

function FieldLabel({ children, optional = false }) {
  return (
    <span className="field-label">
      {children}
      {optional
        ? <span className="field-optional"> (optional)</span>
        : <span className="field-required" aria-hidden="true"> *</span>}
    </span>
  );
}

export default function BorrowingInterface() {
  const { profile } = useAuth();

  const [items, setItems] = useState([]);
  const [roomDepartments, setRoomDepartments] = useState({});
  const [loading, setLoading] = useState(true);

  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [selected, setSelected] = useState({});

  const [borrowDate, setBorrowDate] = useState("");
  const [returnDate, setReturnDate] = useState("");
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [closures, setClosures] = useState(() => recall("/api/calendar-closures") ?? []);
  const [purpose, setPurpose] = useState("");
  

  const [assignmentOptions, setAssignmentOptions] = useState(() => recall("/api/borrowings/assignment-options") ?? {
    departments: [],
    sections: [],
    professors: [],
  });

  const [departmentId, setDepartmentId] = useState("");
  const [sectionId, setSectionId] = useState("");
  const [assignedProfessorId, setAssignedProfessorId] = useState("");
  const [professorQuery, setProfessorQuery] = useState("");
  const [professorSuggestionsOpen, setProfessorSuggestionsOpen] =
    useState(false);
  const [professorHighlight, setProfessorHighlight] = useState(0);
  const [assignmentLoading, setAssignmentLoading] = useState(() => !recall("/api/borrowings/assignment-options"));

  const [submitting, setSubmitting] = useState(false);
  const [borrowerConsent, setBorrowerConsent] = useState(false);

  const [formError, setFormError] = useState("");
  const [successMsg, setSuccessMsg] = useState("");

  const [timesOpen, setTimesOpen] = useState(false);

  const [inventoryView, setInventoryView] = useState(() =>
    typeof window !== "undefined" && window.matchMedia?.("(max-width: 700px)").matches
      ? "cards"
      : "table",
  );
  const [isMobileBorrowing, setIsMobileBorrowing] = useState(() =>
    typeof window !== "undefined" && window.matchMedia?.("(max-width: 700px)").matches,
  );
  const [mobileStep, setMobileStep] = useState(1);

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return undefined;

    const mobileQuery = window.matchMedia("(max-width: 700px)");
    const useBestViewForScreen = (event) => {
      setIsMobileBorrowing(event.matches);
      setInventoryView(event.matches ? "cards" : "table");
    };

    mobileQuery.addEventListener?.("change", useBestViewForScreen);
    return () => mobileQuery.removeEventListener?.("change", useBestViewForScreen);
  }, []);

  function showMobileStep(step) {
    setFormError("");
    setMobileStep(step);
    window.requestAnimationFrame(() => {
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  }

  const [selectedItemDetails, setSelectedItemDetails] = useState(null);

  const [printPreviewOpen, setPrintPreviewOpen] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewDocxBlob, setPreviewDocxBlob] = useState(null);
  const [previewControlNo, setPreviewControlNo] = useState("");

  const borrowerPreviewRef = useRef(null);

  const [borrowingPolicy, setBorrowingPolicy] = useState(
    DEFAULT_BORROWING_POLICY
  );

  const studentName = profile?.full_name || "";
  const studentId = profile?.student_id || "";



  /*
   * ============================================================
   * LOAD INVENTORY
   * ============================================================
   */

  useEffect(() => {
    loadInventory();
    loadBorrowingPolicy();
    loadAssignmentOptions();

    const channel = supabase
      .channel("student-borrowing-inventory")
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "inventory",
        },
        loadInventory
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, []);

  async function loadBorrowingPolicy() {
    try {
      const response = await authenticatedFetch(
        "/api/borrowings/policy"
      );

      if (!response.ok) return;

      const policy = await response.json();

      setBorrowingPolicy({
        maxItemsPerRequest:
          Number(policy.maxItemsPerRequest) ||
          DEFAULT_BORROWING_POLICY.maxItemsPerRequest,

        maxQuantityPerRequest:
          Number(policy.maxQuantityPerRequest) ||
          DEFAULT_BORROWING_POLICY.maxQuantityPerRequest,

        leadTimeDays:
          Number(policy.leadTimeDays) ||
          DEFAULT_BORROWING_POLICY.leadTimeDays,
      });
    } catch {
      // Safe defaults mirror the server policy.
    }
  }

  useEffect(() => {
    let active = true;
    const loadClosures = async () => {
      const keep = startKeeping();
      try {
        const response = await authenticatedFetch("/api/calendar-closures");
        const body = await response.json();
        if (!response.ok) return;
        keep("/api/calendar-closures", body.closures || []);
        if (active) setClosures(body.closures || []);
      } catch { /* The server remains authoritative if this preview cannot load. */ }
    };
    const timer = window.setTimeout(loadClosures, 0);
    window.addEventListener("focus", loadClosures);
    return () => { active = false; window.clearTimeout(timer); window.removeEventListener("focus", loadClosures); };
  }, []);

  async function loadAssignmentOptions() {
    const keep = startKeeping();
    setAssignmentLoading(!recall("/api/borrowings/assignment-options"));

    try {
      const response = await authenticatedFetch(
        "/api/borrowings/assignment-options"
      );

      const body = await response.json();

      if (!response.ok) {
        throw new Error(
          body.message ||
            "Unable to load departments, sections, and professors."
        );
      }

      const options = {
        departments: body.departments || [],
        sections: body.sections || [],
        professors: body.professors || [],
      };
      keep("/api/borrowings/assignment-options", options);
      setAssignmentOptions(options);
    } catch (error) {
      setFormError(error.message);
    } finally {
      setAssignmentLoading(false);
    }
  }

  // Only the first load shows the loading screen: a stock change must not hide a form being filled in.
  async function loadInventory() {
    const [{ data, error }, rooms] = await Promise.all([
      supabase.from("inventory").select("*").order("id"),
      supabase.from("laboratory_rooms").select("id,department_id"),
    ]);

    if (error) {
      console.error(error);
    } else {
      setItems(data || []);
    }

    // Room -> department, so the list shows only items kept in the chosen department's rooms.
    // If this lookup fails the list stays unfiltered; the server still refuses other departments' items.
    if (!rooms.error) {
      setRoomDepartments(Object.fromEntries((rooms.data || []).map((room) => [String(room.id), room.department_id])));
    }

    setLoading(false);
  }

  /*
   * ============================================================
   * FILTER
   * ============================================================
   */

  const filteredItems = useMemo(() => {
    const keyword = deferredSearch.trim().toLowerCase();

    // Items in a room of another department cannot be requested; rooms with no department are shared.
    const departmentItems = departmentId
      ? items.filter((item) => {
          const roomDepartment = roomDepartments[String(item.room_id)];
          return roomDepartment == null || String(roomDepartment) === String(departmentId);
        })
      : items;

    if (!keyword) {
      return departmentItems;
    }

    return departmentItems.filter((item) =>
      String(item.item_name || "")
        .toLowerCase()
        .includes(keyword)
    );
  }, [items, deferredSearch, departmentId, roomDepartments]);

  /*
   * ============================================================
   * SELECTION
   * ============================================================
   */

  function toggleItem(item, checked) {
    setSelected((prev) => {
      const next = { ...prev };

      if (checked) {
        next[item.id] = 1;
      } else {
        delete next[item.id];
      }

      return next;
    });
  }

  function updateQuantity(id, value, max) {
    let qty = parseInt(value, 10);

    if (Number.isNaN(qty)) {
      qty = 1;
    }

    if (qty < 1) {
      qty = 1;
    }

    if (qty > max) {
      qty = max;
    }

    setSelected((prev) => ({
      ...prev,
      [id]: qty,
    }));
  }

  function adjustQuantity(id, change, max) {
    const current = Number(selected[id]) || 1;
    updateQuantity(id, current + change, max);
  }

  /*
   * ============================================================
   * SELECTED ITEMS
   * ============================================================
   */

  const selectedList = useMemo(() => {
    return Object.entries(selected)
      .map(([id, qty]) => {
        const item = items.find(
          (i) => String(i.id) === String(id)
        );

        if (!item) {
          return null;
        }

        return {
          ...item,
          borrowQty: qty,
        };
      })
      .filter(Boolean);
  }, [selected, items]);

  const totalItems = selectedList.length;

  const totalUnits = selectedList.reduce(
    (sum, item) => sum + item.borrowQty,
    0
  );

  const availableSections = useMemo(
    () =>
      assignmentOptions.sections.filter(
        (section) =>
          String(section.departmentId) === String(departmentId)
      ),
    [assignmentOptions.sections, departmentId]
  );

  const professorSuggestions = useMemo(() => {
    const query = professorQuery.trim().toLowerCase();

    return assignmentOptions.professors
      .filter(
        (professor) =>
          String(professor.departmentId) === String(departmentId) &&
          (professor.sectionIds || []).map(String).includes(String(sectionId)) &&
          (!query ||
            professor.fullName
              .toLowerCase()
              .includes(query))
      )
      .slice(0, 8);
  }, [
    assignmentOptions.professors,
    departmentId,
    sectionId,
    professorQuery,
  ]);

  function selectProfessor(professor) {
    setAssignedProfessorId(professor.id);
    setProfessorQuery(professor.fullName);
    setProfessorSuggestionsOpen(false);
    setProfessorHighlight(0);
  }

  /*
   * ============================================================
   * INVENTORY IMAGE
   * ============================================================
   */

  function getItemImage(item) {
    return (
      item.image_url ||
      item.image ||
      item.image_path ||
      item.photo_url ||
      item.photo ||
      ""
    );
  }

  /*
   * ============================================================
   * VALIDATION
   * ============================================================
   */

  function validate(requireConsent = false) {
    if (!studentName.trim()) {
      return "Student name is required.";
    }

    if (!studentId.trim()) {
      return "Student ID is required.";
    }

    if (!departmentId) {
      return "Please select your department.";
    }

    if (!sectionId) {
      return "Please select your section.";
    }

    if (!assignedProfessorId) {
      return "Select an assigned professor from the official suggestions.";
    }

    if (totalItems === 0) {
      return "Please select at least one item.";
    }

    if (totalItems > borrowingPolicy.maxItemsPerRequest) {
      return `Each request may contain at most ${borrowingPolicy.maxItemsPerRequest} different items. You selected ${totalItems}.`;
    }

    if (totalUnits > borrowingPolicy.maxQuantityPerRequest) {
      return `Each request may contain at most ${borrowingPolicy.maxQuantityPerRequest} total units. You selected ${totalUnits}. This is a per-request quantity limit, not an active-request limit.`;
    }

    if (!borrowDate) {
      return "Borrow date is required.";
    }

    if (!returnDate) {
      return "Return date is required.";
    }

    if (new Date(returnDate) < new Date(borrowDate)) {
      return "Return date must be after borrow date.";
    }

    if (Boolean(startTime) !== Boolean(endTime)) return "Enter both borrow and return times, or leave both blank for a full-day request.";
    if (startTime && borrowDate === returnDate && startTime >= endTime) return "Return time must be after borrow time.";

    const closure = closureForSchedule(closures, borrowDate, returnDate, startTime, endTime, departmentId);
    if (closure) return `The selected date is closed for ${closure.title}. Choose an open date.`;

    if (!purpose.trim()) {
      return "Purpose is required.";
    }

    if (requireConsent && !borrowerConsent) {
      return "Confirm the borrower declaration before submitting your request.";
    }

    for (const item of selectedList) {
      const { available } = inventoryTotals(item);

      if (item.borrowQty > available) {
        return `${item.item_name} only has ${available} remaining.`;
      }
    }

    return "";
  }

  const earliestDate = earliestBorrowDate(borrowingPolicy.leadTimeDays);

  const missingDetails = [
    !departmentId && "department",
    !sectionId && "section",
    !assignedProfessorId && "professor",
    !borrowDate && "borrow date",
    !returnDate && "return date",
    !purpose.trim() && "purpose",
    totalItems === 0 && "at least one item",
  ].filter(Boolean);

  function closeTimes() {
    setStartTime("");
    setEndTime("");
    setTimesOpen(false);
  }

  function professorAssignmentLabel(professor) {
    const assignment = (professor.assignments || []).find(
      (entry) => String(entry.sectionId) === String(sectionId)
    );

    return [assignment?.academicYear, assignment?.term]
      .filter(Boolean)
      .join(" · ");
  }

  function validateMobileDetails() {
    if (!studentName.trim()) return "Student name is required.";
    if (!studentId.trim()) return "Student ID is required.";
    if (!departmentId) return "Please select your department.";
    if (!sectionId) return "Please select your section.";
    if (!assignedProfessorId) return "Select an assigned professor from the official suggestions.";
    if (!borrowDate) return "Borrow date is required.";
    if (!returnDate) return "Return date is required.";
    if (new Date(returnDate) < new Date(borrowDate)) return "Return date must be after borrow date.";
    if (Boolean(startTime) !== Boolean(endTime)) return "Enter both borrow and return times, or leave both blank for a full-day request.";
    if (startTime && borrowDate === returnDate && startTime >= endTime) return "Return time must be after borrow time.";

    const closure = closureForSchedule(closures, borrowDate, returnDate, startTime, endTime, departmentId);
    if (closure) return `The selected date is closed for ${closure.title}. Choose an open date.`;
    if (!purpose.trim()) return "Purpose is required.";
    return "";
  }

  function continueToMobileItems() {
    const validation = validateMobileDetails();
    if (validation) {
      setFormError(validation);
      return;
    }
    showMobileStep(2);
  }

  function continueToMobileReview() {
    if (totalItems === 0) {
      setFormError("Please select at least one item.");
      return;
    }
    if (totalItems > borrowingPolicy.maxItemsPerRequest) {
      setFormError(`Each request may contain at most ${borrowingPolicy.maxItemsPerRequest} different items.`);
      return;
    }
    if (totalUnits > borrowingPolicy.maxQuantityPerRequest) {
      setFormError(`Each request may contain at most ${borrowingPolicy.maxQuantityPerRequest} total units.`);
      return;
    }
    showMobileStep(3);
  }

  /*
   * ============================================================
   * SUBMIT
   * ============================================================
   */

  async function handleSubmit(e) {
    if (e) {
      e.preventDefault();
    }

    setFormError("");
    setSuccessMsg("");

    const validation = validate(true);

    if (validation) {
      setFormError(validation);
      return;
    }

    setSubmitting(true);

    try {
      const response = await authenticatedFetch(
        "/api/borrowings",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },

          body: JSON.stringify({
            borrowDate,
            returnDate,
            startTime: startTime || null,
            endTime: endTime || null,
            purpose,
            studentName: studentName.trim(),
            studentId: studentId.trim(),
            departmentId,
            sectionId,
            assignedProfessorId,
            borrowerConsent,

            items: selectedList.map((item) => ({
              inventoryId: item.id,
              quantity: item.borrowQty,
            })),
          }),
        }
      );

      const result = await response.json();

      if (!response.ok) {
        const reason =
          result.validation?.reasons?.[0]?.message;

        throw new Error(
          reason ||
            result.message ||
            "Borrowing request failed validation."
        );
      }

      setSuccessMsg(
        "Borrow request validated and submitted."
      );

      setSelected({});
      setBorrowDate("");
      setReturnDate("");
      setStartTime("");
      setEndTime("");
      setTimesOpen(false);
      setPurpose("");
      setDepartmentId("");
      setSectionId("");
      setAssignedProfessorId("");
      setProfessorQuery("");
      setBorrowerConsent(false);
      setSelectedItemDetails(null);
      setMobileStep(1);
      window.scrollTo({ top: 0, behavior: "smooth" });

      loadInventory();
    } catch (error) {
      setFormError(error.message);
    } finally {
      setSubmitting(false);
    }
  }

  /*
   * ============================================================
   * CONTROL NUMBER
   * ============================================================
   */

  function generateControlNumber(date) {
    const pad = (value) =>
      String(value).padStart(2, "0");

    return (
      "BR-" +
      date.getFullYear() +
      pad(date.getMonth() + 1) +
      pad(date.getDate()) +
      "-" +
      pad(date.getHours()) +
      pad(date.getMinutes()) +
      pad(date.getSeconds())
    );
  }

  /*
   * ============================================================
   * PRINT OFFICIAL BORROWER'S FORM
   * ============================================================
   */

  function getBorrowerFormPayload(controlNo, dateTime) {
    const selectedDepartment = assignmentOptions.departments.find(
      (department) =>
        String(department.id) === String(departmentId)
    );

    const selectedSection = availableSections.find(
      (section) =>
        String(section.id) === String(sectionId)
    );

    const selectedProfessor = assignmentOptions.professors.find(
      (professor) =>
        String(professor.id) === String(assignedProfessorId)
    );

    return {
      laboratory: "CTHM",
      dateTime,
      controlNo,

      // These are the only template fields that are actually
      // written into the official DOCX.
      department:
        selectedDepartment?.name ||
        selectedDepartment?.code ||
        "",

      returnDate,

      // Student/section/professor/purpose remain request data.
      // They are intentionally NOT inserted into the DOCX because
      // those fields do not exist in the official template.
      studentName: studentName.trim(),
      studentId: studentId.trim(),
      section: selectedSection?.name || "",
      assignedProfessor:
        selectedProfessor?.fullName ||
        professorQuery ||
        "",
      purpose: purpose.trim(),

      items: selectedList
        .slice(0, 30)
        .map((item) => ({
          description: item.item_name || "",
          quantity: item.borrowQty || 0,
          released: item.borrowQty || 0,
          returned: "",
          unreturned: "",
          remarks: "",
        })),
    };
  }

  async function generateBorrowerFormFiles() {
    const now = new Date();

    const controlNo = generateControlNumber(now);

    const dateTime = now.toLocaleString("en-PH", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    });

    const formData = getBorrowerFormPayload(
      controlNo,
      dateTime
    );

    const response = await authenticatedFetch(
      "/api/borrower-form",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(formData),
      }
    );

    if (!response.ok) {
      let message =
        "Failed to generate Borrower's Form.";

      try {
        const body = await response.json();

        message =
          body.message ||
          message;

        if (body.error) {
          message += ` (${body.error})`;
        }
      } catch {
        // Response was not JSON.
      }

      throw new Error(message);
    }

    const docxBlob = await response.blob();

    return {
      controlNo,
      docxBlob,
    };
  }
  async function handlePrint() {
    setFormError("");

    if (totalItems === 0) {
      setFormError(
        "Please select at least one item before printing."
      );

      return;
    }

    const validation = validate();

    if (validation) {
      setFormError(validation);
      return;
    }

    setPreviewLoading(true);
    setPrintPreviewOpen(true);

    try {
      const {
        controlNo,
        docxBlob,
      } = await generateBorrowerFormFiles();

      setPreviewDocxBlob(docxBlob);
      setPreviewControlNo(controlNo);

      /*
      * Wait until React has mounted the preview container.
      * Then render the EXACT generated DOCX template
      * inside the browser.
      */
      await new Promise((resolve) => {
        requestAnimationFrame(resolve);
      });

      if (!borrowerPreviewRef.current) {
        throw new Error(
          "Borrower's Form preview container could not be created."
        );
      }

      borrowerPreviewRef.current.innerHTML = "";

      const { renderAsync } = await import("docx-preview").catch(() => {
        throw new Error("The form preview could not load. Check your connection and try again.");
      });

      await renderAsync(
        docxBlob,
        borrowerPreviewRef.current,
        undefined,
        {
          className: "borrower-docx",
          inWrapper: true,
          breakPages: true,
          ignoreWidth: false,
          ignoreHeight: false,
          ignoreFonts: false,
          renderHeaders: true,
          renderFooters: true,
          renderFootnotes: true,
          renderEndnotes: true,
          useBase64URL: true,
          useMathMLPolyfill: true,
        }
      );

      placeBorrowerFormParts(borrowerPreviewRef.current);
      fitPreviewWidth(borrowerPreviewRef.current);
    } catch (error) {
      console.error(
        "Borrower's Form preview error:",
        error
      );

      setPrintPreviewOpen(false);

      setFormError(
        error?.message ||
          "Failed to generate Borrower's Form."
      );
    } finally {
      setPreviewLoading(false);
    }
  }

  function closePrintPreview() {
    setPrintPreviewOpen(false);

    setPreviewDocxBlob(null);
    setPreviewControlNo("");

    if (borrowerPreviewRef.current) {
      borrowerPreviewRef.current.innerHTML = "";
    }
  }

  function downloadBorrowerForm() {
    if (!previewDocxBlob || !previewControlNo) {
      return;
    }

    const url = URL.createObjectURL(
      previewDocxBlob
    );

    const link = document.createElement("a");

    link.href = url;

    link.download =
      `Borrowers-Form-${previewControlNo}.docx`;

    document.body.appendChild(link);

    link.click();

    link.remove();

    window.setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 1000);
  }

function printBorrowerFormPreview() {
  if (!borrowerPreviewRef.current) {
    return;
  }

  const previewContent =
    borrowerPreviewRef.current.innerHTML;

  if (!previewContent.trim()) {
    setFormError(
      "The Borrower's Form preview is not ready yet."
    );

    return;
  }

  const printWindow = window.open(
    "",
    "_blank",
    "width=900,height=1200"
  );

  if (!printWindow) {
    setFormError(
      "Your browser blocked the print window. Allow pop-ups for this site."
    );

    return;
  }

  const styles = Array.from(
    document.querySelectorAll(
      'link[rel="stylesheet"], style'
    )
  )
    .map((element) => element.outerHTML)
    .join("\n");

  printWindow.document.open();

  printWindow.document.write(`
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="UTF-8" />

        <title>
          Borrower's Form
        </title>

        ${styles}

        <style>
          @page {
            size: 8.5in 13in;
            margin: 0;
          }

          html,
          body {
            margin: 0;
            padding: 0;
            background: white;
          }

          body {
            overflow: visible !important;
          }

          .borrower-docx-wrapper {
            display: block !important;
            background: white !important;
            padding: 0 !important;
          }

          .borrower-docx-wrapper > section.borrower-docx {
            margin: 0 !important;
            box-shadow: none !important;
          }
        </style>
      </head>

      <body>
        ${previewContent}

        <script>
          window.onload = function () {
            setTimeout(function () {
              window.print();
            }, 500);
          };
        </script>
      </body>
    </html>
  `);

  printWindow.document.close();
}
  /*
   * ============================================================
   * LIST
   * ============================================================
   */

  function renderInventoryList() {
    if (filteredItems.length === 0) {
      return <p className="request-list-empty">No items match your search.</p>;
    }

    return (
      <ul className="request-list">
        {filteredItems.map((item) => {
          const { available } = inventoryTotals(item);
          const quantity = selected[item.id];
          const checked = quantity !== undefined;
          const name = item.item_name || "Unnamed Item";
          const imageUrl = getItemImage(item);

          return (
            <li key={item.id} className={checked ? "selected" : ""}>
              <button
                type="button"
                className="request-list-item"
                onClick={() => setSelectedItemDetails(item)}
                title="View item details"
              >
                <span className="request-list-image">
                  <FaBoxOpen aria-hidden="true" />
                  {imageUrl && (
                    <img
                      src={imageUrl}
                      alt=""
                      onError={(event) => { event.currentTarget.style.display = "none"; }}
                    />
                  )}
                </span>
                <span className="request-list-text">
                  <strong>{name}</strong>
                  <small className={available <= 0 ? "none" : ""}>
                    {available <= 0 ? "Not available" : `${available} available`}
                  </small>
                </span>
              </button>

              {checked ? (
                <div className="request-stepper">
                  <button
                    type="button"
                    aria-label={quantity <= 1 ? `Remove ${name}` : `One less ${name}`}
                    onClick={() => quantity <= 1 ? toggleItem(item, false) : adjustQuantity(item.id, -1, available)}
                  >
                    −
                  </button>
                  <input
                    type="number"
                    min="1"
                    max={available}
                    aria-label={`Quantity of ${name}`}
                    value={quantity}
                    onChange={(event) => updateQuantity(item.id, event.target.value, available)}
                  />
                  <button
                    type="button"
                    aria-label={`One more ${name}`}
                    disabled={quantity >= available}
                    onClick={() => adjustQuantity(item.id, 1, available)}
                  >
                    +
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="request-add"
                  aria-label={`Add ${name}`}
                  disabled={available <= 0}
                  onClick={() => toggleItem(item, true)}
                >
                  Add
                </button>
              )}
            </li>
          );
        })}
      </ul>
    );
  }

  /*
   * ============================================================
   * CARD VIEW
   * ============================================================
   */

  function renderInventoryCards() {
    if (filteredItems.length === 0) {
      return (
        <div className="inventory-card-empty">

          <div className="inventory-card-empty-icon">
            ☐
          </div>

          <h3>
            No Inventory Found
          </h3>

          <p>
            Try searching for another inventory item.
          </p>

        </div>
      );
    }

    return (
      <div className="inventory-card-grid">

        {filteredItems.map((item) => {

          const { available, total: totalQuantity } =
            inventoryTotals(item);

          const checked =
            selected[item.id] !== undefined;

          const imageUrl =
            getItemImage(item);

          const category =
            item.category ||
            item.item_category ||
            "";

          const unit =
            item.unit ||
            item.unit_type ||
            "";

          const itemCode =
            item.item_code ||
            item.code ||
            item.itemCode ||
            "";

          return (
            <article
              key={item.id}
              className={`inventory-card ${
                checked
                  ? "inventory-card-selected"
                  : ""
              }`}
            >

              {/* IMAGE */}

              <button
                type="button"
                className="inventory-card-image-wrap"
                onClick={() =>
                  setSelectedItemDetails(item)
                }
              >

                {imageUrl ? (
                  <img
                    src={imageUrl}
                    alt={
                      item.item_name ||
                      "Inventory item"
                    }
                    className="inventory-card-image"
                    onError={(e) => {
                      e.currentTarget.style.display =
                        "none";

                      e.currentTarget.parentElement
                        ?.classList.add(
                          "image-failed"
                        );
                    }}
                  />
                ) : (
                  <div className="inventory-card-image-placeholder">
                    <span>
                      No Image
                    </span>
                  </div>
                )}

                <span className="inventory-card-image-overlay">
                  View Details
                </span>

              </button>


              {/* CARD CONTENT */}

              <div className="inventory-card-content">

                <div className="inventory-card-title-row">

                  <div className="inventory-card-title">

                    <h3
                      title={
                        item.item_name || ""
                      }
                    >
                      {item.item_name ||
                        "Unnamed Item"}
                    </h3>

                  </div>

                  <span
                    className={`inventory-stock-badge ${
                      available <= 0
                        ? "out-of-stock"
                        : available <= 3
                        ? "low-stock"
                        : ""
                    }`}
                  >
                    {available <= 0
                      ? "Unavailable"
                      : `${available} Available`}
                  </span>

                </div>


                {/* CARD DETAILS */}

                <div className="inventory-card-details">

                  {category && (
                    <div className="inventory-card-detail">
                      <span>
                        Category
                      </span>

                      <strong>
                        {category}
                      </strong>
                    </div>
                  )}

                  {itemCode && (
                    <div className="inventory-card-detail">
                      <span>
                        Item Code
                      </span>

                      <strong>
                        {itemCode}
                      </strong>
                    </div>
                  )}

                  {unit && (
                    <div className="inventory-card-detail">
                      <span>
                        Unit
                      </span>

                      <strong>
                        {unit}
                      </strong>
                    </div>
                  )}

                  <div className="inventory-card-detail">
                    <span>
                      Total Stock
                    </span>

                    <strong>
                      {totalQuantity}
                    </strong>
                  </div>

                </div>


                {/* SELECTION */}

                <div className="inventory-card-actions">

                  <label className="inventory-card-select">

                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={
                        available <= 0
                      }
                      onChange={(e) =>
                        toggleItem(
                          item,
                          e.target.checked
                        )
                      }
                    />

                    <span>
                      Select item
                    </span>

                  </label>


                  <div className="inventory-card-quantity">

                    <span>
                      Quantity
                    </span>

                    <div className="inventory-quantity-stepper">
                      <button
                        type="button"
                        className="mobile-quantity-button"
                        aria-label={`Decrease quantity for ${item.item_name || "item"}`}
                        disabled={!checked || Number(selected[item.id]) <= 1}
                        onClick={() => adjustQuantity(item.id, -1, available)}
                      >
                        −
                      </button>

                      <input
                        type="number"
                        inputMode="numeric"
                        min="1"
                        max={available}
                        className="qty-input"
                        aria-label={`Quantity for ${item.item_name || "item"}`}
                        disabled={!checked}
                        value={
                          selected[item.id] ??
                          ""
                        }
                        onFocus={(event) => event.currentTarget.select()}
                        onChange={(e) =>
                          updateQuantity(
                            item.id,
                            e.target.value,
                            available
                          )
                        }
                      />

                      <button
                        type="button"
                        className="mobile-quantity-button"
                        aria-label={`Increase quantity for ${item.item_name || "item"}`}
                        disabled={!checked || Number(selected[item.id]) >= available}
                        onClick={() => adjustQuantity(item.id, 1, available)}
                      >
                        +
                      </button>
                    </div>

                  </div>

                </div>


                {/* DETAILS BUTTON */}

                <button
                  type="button"
                  className="inventory-card-details-btn"
                  onClick={() =>
                    setSelectedItemDetails(item)
                  }
                >
                  View Item Details

                  <span>
                    →
                  </span>

                </button>

              </div>

            </article>
          );
        })}

      </div>
    );
  }

  /*
   * ============================================================
   * LOADING
   * ============================================================
   */

  if (loading) {
    return (
      <div className="borrow-page">

        <div className="borrow-loading">
          Loading inventory...
        </div>

      </div>
    );
  }

  /*
   * ============================================================
   * PAGE
   * ============================================================
   */

  return (
    <div className={`borrow-page mobile-step-${mobileStep}`}>

      {/* HEADER */}

      <header className="borrow-header">

        <h1>
          Borrow Items
        </h1>

        <p className="borrow-subtitle">
          Fill in the details, add your items, then submit.
        </p>

      </header>

      {isMobileBorrowing && (
        <nav className="mobile-borrow-progress" aria-label="Borrow request progress">
          {[1, 2, 3].map((step) => (
            <div key={step} className={step === mobileStep ? "active" : step < mobileStep ? "complete" : ""}>
              <span>{step < mobileStep ? "✓" : step}</span>
              <small>{step === 1 ? "Request" : step === 2 ? "Items" : "Review"}</small>
            </div>
          ))}
        </nav>
      )}


      {/* SUCCESS */}

      {successMsg && (
        <div className="top-success">
          {successMsg}
        </div>
      )}


      {/* MAIN PANEL */}

      <section className="borrow-panel">

        {/* BORROWING INFORMATION */}

        <div className="borrowing-information">

          <div className="information-heading">

            <span className="mobile-step-kicker">Step 1 of 3</span>

            <h2>
              <span className="desktop-borrow-copy">1. Request details</span>
              <span className="mobile-borrow-copy">Tell us about your request</span>
            </h2>

            <p>
              <span className="desktop-borrow-copy">Fields marked <span className="field-required">*</span> are required.</span>
              <span className="mobile-borrow-copy">Choose your department, professor, schedule, and purpose.</span>
            </p>

          </div>


          <p className="borrower-identity">
            <span>Borrowing as <strong>{studentName || "No name on your account"}</strong></span>
            <span>Student ID <strong>{studentId || "Not on your account"}</strong></span>
          </p>

          <div className="details-grid">

            <label>
              <FieldLabel>Department</FieldLabel>

              <select
                value={departmentId}
                aria-required="true"
                disabled={assignmentLoading}
                onChange={(event) => {

                  setDepartmentId(
                    event.target.value
                  );

                  setSectionId("");
                  setAssignedProfessorId("");
                  setProfessorQuery("");

                }}
              >

                <option value="">
                  {assignmentLoading
                    ? "Loading departments..."
                    : "Select department"}
                </option>

                {assignmentOptions.departments.map(
                  (department) => (

                    <option
                      key={department.id}
                      value={department.id}
                    >
                      {department.code} —{" "}
                      {department.name}
                    </option>

                  )
                )}

              </select>

            </label>


            <label>
              <FieldLabel>Section</FieldLabel>

              <select
                value={sectionId}
                aria-required="true"
                disabled={
                  !departmentId ||
                  assignmentLoading
                }
                onChange={(event) => {
                  setSectionId(event.target.value);
                  setAssignedProfessorId("");
                  setProfessorQuery("");
                }}
              >

                <option value="">
                  {departmentId
                    ? "Select section"
                    : "Select a department first"}
                </option>

                {availableSections.map(
                  (section) => (

                    <option
                      key={section.id}
                      value={section.id}
                    >
                      {section.name}
                    </option>

                  )
                )}

              </select>

            </label>


            {/* PROFESSOR */}

            <label className="professor-combobox-field">

              <FieldLabel>Assigned professor</FieldLabel>

              <div className="professor-combobox">

                <input
                  type="text"
                  role="combobox"
                  aria-required="true"
                  aria-autocomplete="list"
                  aria-expanded={
                    professorSuggestionsOpen
                  }
                  aria-controls="professor-suggestions"
                  disabled={
                    !departmentId ||
                    !sectionId ||
                    assignmentLoading
                  }
                  value={professorQuery}
                  placeholder={
                    sectionId
                      ? "Type the professor's name..."
                      : "Select a section first"
                  }
                  onFocus={() =>
                    setProfessorSuggestionsOpen(
                      true
                    )
                  }
                  onBlur={() =>
                    setProfessorSuggestionsOpen(
                      false
                    )
                  }
                  onChange={(event) => {

                    setProfessorQuery(
                      event.target.value
                    );

                    setAssignedProfessorId("");

                    setProfessorHighlight(0);

                    setProfessorSuggestionsOpen(
                      true
                    );

                  }}
                  onKeyDown={(event) => {

                    if (
                      event.key ===
                      "Escape"
                    ) {
                      setProfessorSuggestionsOpen(
                        false
                      );
                    }

                    if (
                      event.key ===
                        "ArrowDown" &&
                      professorSuggestions.length
                    ) {

                      event.preventDefault();

                      setProfessorSuggestionsOpen(
                        true
                      );

                      setProfessorHighlight(
                        (index) =>
                          (index + 1) %
                          professorSuggestions.length
                      );

                    }

                    if (
                      event.key ===
                        "ArrowUp" &&
                      professorSuggestions.length
                    ) {

                      event.preventDefault();

                      setProfessorSuggestionsOpen(
                        true
                      );

                      setProfessorHighlight(
                        (index) =>
                          (index -
                            1 +
                            professorSuggestions.length) %
                          professorSuggestions.length
                      );

                    }

                    if (
                      event.key ===
                        "Enter" &&
                      professorSuggestionsOpen &&
                      professorSuggestions[
                        professorHighlight
                      ]
                    ) {

                      event.preventDefault();

                      selectProfessor(
                        professorSuggestions[
                          professorHighlight
                        ]
                      );

                    }

                  }}
                />


                {professorSuggestionsOpen &&
                  departmentId && (

                    <div
                      id="professor-suggestions"
                      className="professor-suggestions"
                      role="listbox"
                    >

                      {professorSuggestions.length ? (

                        professorSuggestions.map(
                          (
                            professor,
                            index
                          ) => (

                            <button
                              type="button"
                              role="option"
                              aria-selected={
                                assignedProfessorId ===
                                  professor.id ||
                                professorHighlight ===
                                  index
                              }
                              key={
                                professor.id
                              }
                              onMouseDown={(
                                event
                              ) =>
                                event.preventDefault()
                              }
                              onClick={() =>
                                selectProfessor(
                                  professor
                                )
                              }
                            >

                              <strong>
                                {
                                  professor.fullName
                                }
                              </strong>

                              <span>
                                {professorAssignmentLabel(professor) ||
                                  assignmentOptions.departments.find(
                                    (department) =>
                                      String(department.id) ===
                                      String(professor.departmentId)
                                  )?.name}
                              </span>

                            </button>

                          )
                        )

                      ) : (

                        <div className="professor-no-results">
                          No active Professor is assigned to this section for the current academic period.
                        </div>

                      )}

                    </div>

                  )}

              </div>


              {assignedProfessorId && (
                <small className="professor-selected-hint">
                  Official professor account selected
                </small>
              )}

            </label>


            {/* SCHEDULE */}

            <label>
              <FieldLabel>Borrow date</FieldLabel>

              <input
                type="date"
                aria-required="true"
                aria-describedby="borrow-date-hint"
                min={earliestDate}
                value={borrowDate}
                onChange={(e) =>
                  setBorrowDate(
                    e.target.value
                  )
                }
              />

              <small id="borrow-date-hint" className="field-hint">
                Earliest: {shortDate(earliestDate)} ({borrowingPolicy.leadTimeDays} days&apos; notice)
              </small>

            </label>

            <label>
              <FieldLabel>Return date</FieldLabel>

              <input
                type="date"
                aria-required="true"
                min={borrowDate || earliestDate}
                value={returnDate}
                onChange={(e) =>
                  setReturnDate(
                    e.target.value
                  )
                }
              />

            </label>

            {timesOpen ? (
              <div className="borrow-times" role="group" aria-label="Borrow and return times">
                <label>
                  <FieldLabel optional>Borrow time</FieldLabel>
                  <input type="time" value={startTime} onChange={(event) => setStartTime(event.target.value)} />
                </label>

                <label>
                  <FieldLabel optional>Return time</FieldLabel>
                  <input type="time" value={endTime} onChange={(event) => setEndTime(event.target.value)} />
                </label>

                <button type="button" className="borrow-times-toggle" onClick={closeTimes}>
                  Use the full day instead
                </button>
              </div>
            ) : (
              <div className="borrow-times-closed">
                <span className="field-label">Time</span>
                <p>Full day</p>
                <button type="button" className="borrow-times-toggle" onClick={() => setTimesOpen(true)}>
                  Set specific times (optional)
                </button>
              </div>
            )}


            {/* PURPOSE */}

            <label className="purpose-field">

              <FieldLabel>Purpose</FieldLabel>

              <textarea
                rows={2}
                aria-required="true"
                value={purpose}
                maxLength={500}
                onChange={(e) =>
                  setPurpose(
                    e.target.value
                  )
                }
                placeholder="What will you use the items for? e.g. Plated dessert practical exam"
              />

            </label>

          </div>

          <div className="mobile-step-actions mobile-step-one-actions">
            <button type="button" className="mobile-primary-action" onClick={continueToMobileItems}>
              Continue to Items <span aria-hidden="true">→</span>
            </button>
          </div>

        </div>


        {/* ERROR */}

        {formError && isMobileBorrowing && (
          <p className="form-error top-error" role="alert">
            {formError}
          </p>
        )}


        <div className="request-items-section">

        {/* INVENTORY HEADER */}

        <div className="table-heading">

          <div className="table-heading-left">

            <div>

              <span className="mobile-step-kicker">Step 2 of 3</span>

              <h2>
                <span className="desktop-borrow-copy">2. Add items</span>
                <span className="mobile-borrow-copy">Choose your items</span>
              </h2>

              <p>
                <span className="desktop-borrow-copy">
                  {departmentId
                    ? "Showing items you can borrow from your department."
                    : "Choose your department first to see only the items you can borrow."}
                </span>
                <span className="mobile-borrow-copy">Search, select an item, then enter how many you need.</span>
              </p>

            </div>

          </div>


          <div className="inventory-view-controls">

            <button
              type="button"
              className={`inventory-view-btn ${
                inventoryView === "table"
                  ? "active"
                  : ""
              }`}
              onClick={() =>
                setInventoryView(
                  "table"
                )
              }
            >
              List
            </button>


            <button
              type="button"
              className={`inventory-view-btn ${
                inventoryView === "cards"
                  ? "active"
                  : ""
              }`}
              onClick={() =>
                setInventoryView(
                  "cards"
                )
              }
            >
              Cards
            </button>


          </div>

        </div>


        {/* SEARCH */}

        <div className="filter-bar">

          <div className="search-field">

            <input
              type="text"
              placeholder="Search items..."
              aria-label="Search items"
              value={search}
              onChange={(e) =>
                setSearch(
                  e.target.value
                )
              }
            />

          </div>

        </div>


        {/* INVENTORY */}

        {inventoryView === "table" ? (

          renderInventoryList()

        ) : (

          <div className="inventory-cards-wrap">
            {renderInventoryCards()}
          </div>

        )}

        </div>

        <div className="mobile-step-actions mobile-item-navigation">
          <button type="button" className="mobile-secondary-action" onClick={() => showMobileStep(1)}>Back</button>
          <button type="button" className="mobile-primary-action" onClick={continueToMobileReview}>
            Review Request <span aria-hidden="true">→</span>
          </button>
        </div>


        {/* FOOTER */}

        <div className="borrow-footer">

          <div className="mobile-review-heading">
            <span className="mobile-step-kicker">Step 3 of 3</span>
            <strong>Review and submit</strong>
            <p>Check your selected quantity, confirm the request, then submit.</p>
          </div>

          <h2 className="request-summary-title">3. Review and submit</h2>

          <div className="request-summary-items">
            {selectedList.length === 0 && (
              <p>No items yet. Add them from the list.</p>
            )}
            {selectedList.map((item) => (
              <div key={item.id}>
                <span>{item.item_name || "Unnamed Item"}</span>
                <strong>×{item.borrowQty}</strong>
                <button
                  type="button"
                  aria-label={`Remove ${item.item_name || "item"}`}
                  onClick={() => toggleItem(item, false)}
                >
                  ×
                </button>
              </div>
            ))}
          </div>

          <p className={`request-summary-total ${totalUnits > borrowingPolicy.maxQuantityPerRequest ? "exceeded" : ""}`}>
            <span>Total quantity</span>
            <strong>{totalUnits} of {borrowingPolicy.maxQuantityPerRequest} allowed</strong>
          </p>

          {missingDetails.length > 0 && (
            <p className="request-summary-missing">
              <strong>Still needed:</strong> {missingDetails.join(", ")}
            </p>
          )}

          <label className="borrower-consent-field">
            <input type="checkbox" checked={borrowerConsent} onChange={(event) => setBorrowerConsent(event.target.checked)} />
            <span>I confirm that the request information is correct and authorize the system to apply a snapshot of my saved borrower signature to this request.</span>
          </label>

          {formError && !isMobileBorrowing && (
            <p className="form-error" role="alert">{formError}</p>
          )}

          <div className="borrow-footer-actions">

            <button
              type="button"
              className="borrow-action-btn borrow-print-btn"
              onClick={handlePrint}
            >
              Preview form
            </button>


            <button
              type="button"
              className="borrow-action-btn submit-btn-main"
              onClick={handleSubmit}
              disabled={submitting}
            >
              {submitting
                ? "Submitting..."
                : "Submit Request"}
            </button>

          </div>

          <button type="button" className="mobile-review-back" onClick={() => showMobileStep(2)}>
            ← Back to items
          </button>

        </div>

      </section>



      {/* ========================================================
    OFFICIAL BORROWER'S FORM PREVIEW
    ======================================================== */}

{printPreviewOpen && (
  <div
    className="borrower-preview-overlay"
    onMouseDown={(event) => {
      if (event.target === event.currentTarget) {
        closePrintPreview();
      }
    }}
  >
    <div className="borrower-preview-modal">

      {/* HEADER */}
      <div className="borrower-preview-header">
        <div>
          <span className="borrower-preview-eyebrow">
            OFFICIAL DOCUMENT PREVIEW
          </span>

          <h2>Borrower's Form</h2>

          <p>
            Preview of the official Borrower's Form template.
          </p>
        </div>

        <button
          type="button"
          className="borrower-preview-close"
          onClick={closePrintPreview}
          aria-label="Close preview"
        >
          ×
        </button>
      </div>

      {/* DOCUMENT BODY */}
      <div className="borrower-preview-body">

        {previewLoading && (
          <div className="borrower-preview-loading">
            <div className="borrower-preview-spinner" />

            <strong>
              Generating official form…
            </strong>

            <span>
              Preparing the official template for preview.
            </span>
          </div>
        )}

        <div
          ref={borrowerPreviewRef}
          className="borrower-preview-docx"
          style={{
            display: previewLoading ? "none" : "block",
          }}
        />
      </div>

      {/* FOOTER */}
      <div className="borrower-preview-footer">

        <div className="borrower-preview-control">
          {previewControlNo && (
            <span>
              Control No.{" "}
              <strong>{previewControlNo}</strong>
            </span>
          )}
        </div>

        <div className="borrower-preview-actions">

          <button
            type="button"
            className="borrower-preview-secondary"
            onClick={closePrintPreview}
          >
            Close
          </button>

          <button
            type="button"
            className="borrower-preview-secondary"
            onClick={printBorrowerFormPreview}
            disabled={
              previewLoading ||
              !previewDocxBlob
            }
          >
            Print
          </button>

          <button
            type="button"
            className="borrower-preview-primary"
            onClick={downloadBorrowerForm}
            disabled={
              previewLoading ||
              !previewDocxBlob
            }
          >
            Download DOCX
          </button>

        </div>
      </div>

    </div>
  </div>
)}
      {/* ========================================================
          ITEM DETAILS MODAL
          ======================================================== */}

      {selectedItemDetails && (

        <div
          className="item-details-overlay"
          onMouseDown={(e) => {

            if (
              e.target ===
              e.currentTarget
            ) {
              setSelectedItemDetails(
                null
              );
            }

          }}
        >

          <div className="item-details-modal">

            {/* HEADER */}

            <div className="item-details-header">

              <div>

                <h2>
                  {
                    selectedItemDetails.item_name ||
                    "Unnamed Item"
                  }
                </h2>

              </div>


              <button
                type="button"
                className="item-details-close"
                aria-label="Close item details"
                onClick={() =>
                  setSelectedItemDetails(
                    null
                  )
                }
              >
                ×
              </button>

            </div>


            {/* BODY */}

            <div className="item-details-body">

              {/* IMAGE */}

              <div className="item-details-image-section">

                {getItemImage(
                  selectedItemDetails
                ) ? (

                  <img
                    src={getItemImage(
                      selectedItemDetails
                    )}
                    alt={
                      selectedItemDetails.item_name ||
                      "Inventory item"
                    }
                    className="item-details-image"
                    onError={(e) => {
                      e.currentTarget.style.display =
                        "none";

                      e.currentTarget.parentElement
                        ?.classList.add(
                          "image-failed"
                        );
                    }}
                  />

                ) : (

                  <div className="item-details-image-placeholder">
                    <span>
                      No Image Available
                    </span>
                  </div>

                )}

              </div>


              {/* INFORMATION */}

              <div className="item-details-information">

                <div className="item-details-stock">

                  <div>

                    <span>
                      Available Quantity
                    </span>

                    <strong>
                      {
                        inventoryTotals(
                          selectedItemDetails
                        ).available
                      }
                    </strong>

                  </div>

                  <span
                    className={`item-details-status ${
                      inventoryTotals(
                        selectedItemDetails
                      ).available <= 0
                        ? "unavailable"
                        : "available"
                    }`}
                  >
                    {
                      inventoryTotals(
                        selectedItemDetails
                      ).available > 0
                        ? "Available"
                        : "Unavailable"
                    }
                  </span>

                </div>


                <div className="item-details-grid">

                  <div>
                    <span>
                      Item Name
                    </span>

                    <strong>
                      {
                        selectedItemDetails.item_name ||
                        "—"
                      }
                    </strong>
                  </div>


                  <div>
                    <span>
                      Item Code
                    </span>

                    <strong>
                      {
                        selectedItemDetails.item_code ||
                        selectedItemDetails.code ||
                        "—"
                      }
                    </strong>
                  </div>


                  <div>
                    <span>
                      Category
                    </span>

                    <strong>
                      {
                        selectedItemDetails.category ||
                        selectedItemDetails.item_category ||
                        "—"
                      }
                    </strong>
                  </div>


                  <div>
                    <span>
                      Unit
                    </span>

                    <strong>
                      {
                        selectedItemDetails.unit ||
                        selectedItemDetails.unit_type ||
                        "—"
                      }
                    </strong>
                  </div>


                  <div>
                    <span>
                      Total Quantity
                    </span>

                    <strong>
                      {
                        inventoryTotals(
                          selectedItemDetails
                        ).total
                      }
                    </strong>
                  </div>


                  <div>
                    <span>
                      Available
                    </span>

                    <strong>
                      {
                        inventoryTotals(
                          selectedItemDetails
                        ).available
                      }
                    </strong>
                  </div>

                </div>


                <div className="item-details-selection">

                  <label className="item-details-checkbox">

                    <input
                      type="checkbox"
                      checked={
                        selected[
                          selectedItemDetails.id
                        ] !== undefined
                      }
                      disabled={
                        inventoryTotals(
                          selectedItemDetails
                        ).available <= 0
                      }
                      onChange={(e) =>
                        toggleItem(
                          selectedItemDetails,
                          e.target.checked
                        )
                      }
                    />

                    <span>
                      Select this item for borrowing
                    </span>

                  </label>


                  {selected[
                    selectedItemDetails.id
                  ] !== undefined && (

                    <div className="item-details-quantity">

                      <label>
                        Quantity
                      </label>

                      <input
                        type="number"
                        min="1"
                        max={
                          inventoryTotals(
                            selectedItemDetails
                          ).available
                        }
                        value={
                          selected[
                            selectedItemDetails.id
                          ] ?? 1
                        }
                        onChange={(e) =>
                          updateQuantity(
                            selectedItemDetails.id,
                            e.target.value,
                            inventoryTotals(
                              selectedItemDetails
                            ).available
                          )
                        }
                      />

                    </div>

                  )}

                </div>

              </div>

            </div>


            {/* FOOTER */}

            <div className="item-details-footer">

              <button
                type="button"
                className="action-btn secondary-btn"
                onClick={() =>
                  setSelectedItemDetails(
                    null
                  )
                }
              >
                Close
              </button>

            </div>

          </div>

        </div>

      )}

    </div>
  );
}
