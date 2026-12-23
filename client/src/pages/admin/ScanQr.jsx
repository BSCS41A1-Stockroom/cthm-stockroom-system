import { useCallback, useEffect, useRef, useState } from "react";
import { authenticatedFetch } from "../../lib/api";
import { useFeedback } from "../../components/common/feedbackContext";
import { supabase } from "../../lib/supabase";
import QRCode from "qrcode";
import {
  FaCamera,
  FaCheckCircle,
  FaMobileAlt,
  FaQrcode,
  FaTimes,
  FaUsb,
  FaSearch,
  FaKeyboard,
} from "react-icons/fa";
import { pairedTransactionReady } from "../../utils/qrPairing";
import "../../styles/qr.css";

// The USB scanner types into the focused field, so it is focused on mount like
// autoFocus did, but without scrolling the page past its header.
const focusWithoutScrolling = (input) => input?.focus({ preventScroll: true });

export default function ScanQr() {
  const { confirm, prompt } = useFeedback();

  const scanner = useRef(null);
  const scanLock = useRef(false);

  const [cameraActive, setCameraActive] = useState(false);
  const [scanValue, setScanValue] = useState("");
  const [result, setResult] = useState(null);
  const [verified, setVerified] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const [pairing, setPairing] = useState(null);
  const [pairingImage, setPairingImage] = useState("");
  const [cameras, setCameras] = useState([]);
  const [cameraId, setCameraId] = useState("");

  /*
   * Overall transaction type:
   * manual = manually select/search transaction
   * qr     = QR scanning workflow
   */
  // Scanning the borrower's QR is the normal path; manual is the fallback and needs a reason.
  const [transactionMethod, setTransactionMethod] = useState("qr");
  const [manualReason, setManualReason] = useState("");

  /*
   * Transaction action:
   * claim  = release/claim items
   * return = return borrowed items
   */
  const [mode, setMode] = useState("claim");

  const [returnRequest, setReturnRequest] = useState(null);
  const [returnForm, setReturnForm] = useState(null);

  const [assetTokens, setAssetTokens] = useState([]);
  const [assetScanValue, setAssetScanValue] = useState("");
  const [returnAssets, setReturnAssets] = useState([]);
  const [missingAssets, setMissingAssets] = useState([]);

  /*
   * Manual transaction data
   */
  const [manualTransactions, setManualTransactions] = useState([]);
  const [manualSearch, setManualSearch] = useState("");
  const [manualLoading, setManualLoading] = useState(false);

  /*
   * =========================================================
   * RESET
   * =========================================================
   */

  const clearResult = useCallback(() => {
    setResult(null);
    setVerified(false);
    setManualReason("");
    setReturnRequest(null);
    setReturnForm(null);
    setAssetTokens([]);
    setReturnAssets([]);
    setMissingAssets([]);
    setAssetScanValue("");
  }, []);

  /*
   * =========================================================
   * RETURN REQUEST SELECTION
   * =========================================================
   */

  function selectReturnRequest(request) {
    setReturnAssets([]);
    setMissingAssets([]);
    setAssetScanValue("");

    if (!request) {
      setReturnRequest(null);
      setReturnForm(null);
      return;
    }

    setReturnRequest(request);

    setReturnForm({
      idempotencyKey: crypto.randomUUID(),
      remarks: "",
      items: (request.items || []).map((item) => ({
        inventoryId: item.inventoryId,
        name: item.name,
        outstandingQuantity: Number(
          item.outstandingQuantity ?? item.quantity ?? 0
        ),
        goodQuantity: 0,
        damagedQuantity: 0,
        missingQuantity: 0,
        conditionNote: "",
      })),
    });
  }

  /*
   * =========================================================
   * MANUAL TRANSACTION SELECTION
   * =========================================================
   */

  function selectManualTransaction(request) {
    if (!request) return;

    setMessage("");
    setVerified(false);

    setAssetTokens([]);
    setReturnAssets([]);
    setMissingAssets([]);
    setAssetScanValue("");

    /*
     * MANUAL CLAIM
     */
    if (mode === "claim") {
      setResult({
        mode: "claim",
        manual: true,
        borrower: {
          fullName:
            request.studentName ||
            request.borrowerName ||
            request.fullName ||
            "Unknown borrower",
          studentId:
            request.studentId ||
            request.student_id ||
            "",
        },
        request,
        claimToken: request.claimToken || null,
      });

      return;
    }

    /*
     * MANUAL RETURN
     */
    setReturnRequest(request);

    setReturnForm({
      idempotencyKey: crypto.randomUUID(),
      remarks: "",
      items: (request.items || []).map((item) => ({
        inventoryId: item.inventoryId,
        name: item.name,
        outstandingQuantity: Number(
          item.outstandingQuantity ?? item.quantity ?? 0
        ),
        goodQuantity: 0,
        damagedQuantity: 0,
        missingQuantity: 0,
        conditionNote: "",
      })),
    });

    setResult({
      mode: "return",
      manual: true,
      borrower: {
        fullName:
          request.studentName ||
          request.borrowerName ||
          request.fullName ||
          "Unknown borrower",
        studentId:
          request.studentId ||
          request.student_id ||
          "",
      },
      requests: [request],
    });
  }

  
  /*
   * =========================================================
   * LOAD MANUAL TRANSACTIONS
   * =========================================================
   */

  const loadManualTransactions = useCallback(async () => {
    setManualLoading(true);

    try {
      const response = await authenticatedFetch("/api/borrowings");

      const body = await response.json();

      if (!response.ok) {
        throw new Error(
          body.message || "Unable to load borrowing transactions."
        );
      }

      const rows = Array.isArray(body)
        ? body
        : Array.isArray(body.requests)
          ? body.requests
          : Array.isArray(body.borrowings)
            ? body.borrowings
            : [];

      setManualTransactions(rows);
    } catch (error) {
      setManualTransactions([]);
      setMessage(
        error?.message || "Unable to load borrowing transactions."
      );
    } finally {
      setManualLoading(false);
    }
  }, []);

  /*
   * Load transactions whenever Manual is selected.
   */
  useEffect(() => {
    if (transactionMethod !== "manual") return;

    loadManualTransactions();
  }, [transactionMethod, mode, loadManualTransactions]);

  /*
   * =========================================================
   * MANUAL FILTER
   * =========================================================
   */

  const filteredManualTransactions = manualTransactions.filter(
    (request) => {
      const status = String(request.status || "").toLowerCase();

      /*
       * Claim only shows requests that are ready to be released.
       */
      if (mode === "claim") {
        if (!["approved", "ready"].includes(status)) {
          return false;
        }
      }

      /*
       * Return only shows currently borrowed transactions.
       */
      if (mode === "return") {
        if (status !== "borrowed") {
          return false;
        }
      }

      const query = manualSearch.trim().toLowerCase();

      if (!query) return true;

      const requestId = `br-${String(request.id).padStart(3, "0")}`;

      const itemNames = (request.items || [])
        .map((item) => item.name)
        .filter(Boolean)
        .join(" ");

      const searchable = [
        requestId,
        request.id,
        request.studentName,
        request.studentId,
        request.borrowerName,
        request.borrowerId,
        request.departmentName,
        request.departmentCode,
        request.sectionName,
        request.purpose,
        itemNames,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();

      return searchable.includes(query);
    }
  );

  /*
   * =========================================================
   * CAMERA
   * =========================================================
   */

  async function stopCamera() {
    const current = scanner.current;

    scanner.current = null;

    if (current?.isScanning) {
      await current.stop().catch(() => {});
    }

    await current?.clear().catch(() => {});

    setCameraActive(false);
  }

  useEffect(() => {
    return () => {
      const current = scanner.current;

      if (current?.isScanning) {
        current.stop().catch(() => {});
      }
    };
  }, []);

  /*
   * =========================================================
   * RESULT MODAL BODY LOCK
   * =========================================================
   */

  useEffect(() => {
    if (!result) return undefined;

    const previousOverflow = document.body.style.overflow;

    const closeOnEscape = (event) => {
      if (event.key === "Escape" && !busy) {
        clearResult();
      }
    };

    document.body.style.overflow = "hidden";

    document.addEventListener("keydown", closeOnEscape);

    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [result, busy, clearResult]);

  /*
   * =========================================================
   * PHONE PAIRING
   * =========================================================
   */

  useEffect(() => {
    if (!pairing?.id) return undefined;

    let active = true;
    let received = false;

    const receive = async () => {
      if (received) return;

      try {
        const response = await authenticatedFetch(
          `/api/qr/pairings/${pairing.id}`
        );

        if (!active) return;

        const body = await response.json();

        if (!response.ok) {
          throw new Error(
            body.message || "Unable to receive the phone scan."
          );
        }

        if (!pairedTransactionReady(body)) {
          setPairing((current) =>
            current?.id === pairing.id
              ? { ...current, status: body.status }
              : current
          );

          return;
        }

        received = true;

        setResult(body);
        setVerified(false);
        setMessage("Account QR received from the paired phone.");

        if (body.mode === "return") {
          setMode("return");

          if (
            Array.isArray(body.requests) &&
            body.requests.length === 1
          ) {
            selectReturnRequest(body.requests[0]);
          }
        }
        await authenticatedFetch(
          `/api/qr/pairings/${pairing.id}`,
          {
            method: "DELETE",
          }
        ).catch(() => {});

        setPairing(null);
        setPairingImage("");
      } catch (error) {
        if (active) {
          setMessage(error.message);
        }
      }
    };

    const channel = supabase
      .channel(`scanner-pairing-${pairing.id}`)
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "qr_scanner_sessions",
          filter: `id=eq.${pairing.id}`,
        },
        receive
      )
      .subscribe();

    const fallback = window.setInterval(receive, 3000);

    return () => {
      active = false;
      window.clearInterval(fallback);
      supabase.removeChannel(channel);
    };
  }, [pairing?.id]);

  /*
   * =========================================================
   * ACCOUNT QR LOOKUP
   * =========================================================
   */

  async function lookup(token) {
    const normalized = String(token ?? "").trim();

    if (!normalized || scanLock.current) return;

    if (
      normalized.startsWith("cthmasset.") &&
      result
    ) {
      return result.mode === "return"
        ? lookupReturnAsset(normalized)
        : lookupAsset(normalized);
    }

    scanLock.current = true;

    setBusy(true);
    setMessage("");
    setResult(null);
    setVerified(false);

    try {
      const response = await authenticatedFetch(
        "/api/qr/lookup",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            token: normalized,
            mode,
          }),
        }
      );

      const body = await response.json();

      if (!response.ok) {
        throw new Error(
          body.message || "Unable to read this account QR."
        );
      }

      setResult(body);
      setScanValue("");

      if (
        body.mode === "return" &&
        Array.isArray(body.requests) &&
        body.requests.length === 1
      ) {
        selectReturnRequest(body.requests[0]);
      }

      await stopCamera();
    } catch (error) {
      setMessage(error.message);
    } finally {
      scanLock.current = false;
      setBusy(false);
    }
  }

  /*
   * =========================================================
   * RELEASE ASSET QR
   * =========================================================
   */

  async function lookupAsset(token) {
    const normalized = String(token ?? "").trim();

    if (
      !normalized ||
      scanLock.current ||
      !result?.request
    ) {
      return;
    }

    scanLock.current = true;
    setBusy(true);
    setMessage("");

    try {
      const response = await authenticatedFetch(
        "/api/qr/assets/lookup",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            token: normalized,
          }),
        }
      );

      const body = await response.json();

      if (!response.ok) {
        throw new Error(
          body.message || "Unable to read this asset QR."
        );
      }

      const requested = result.request.items.find(
        (item) =>
          String(item.inventoryId) ===
            String(body.asset.inventoryId) &&
          item.trackingType === "serialized"
      );

      if (!requested) {
        throw new Error(
          `${body.asset.assetNumber} is not a serialized item in this request.`
        );
      }

      if (
        body.asset.status !== "available" ||
        !["good", "fair"].includes(body.asset.condition)
      ) {
        throw new Error(
          `${body.asset.assetNumber} is not available for release.`
        );
      }

      if (
        assetTokens.some(
          (entry) => entry.asset.id === body.asset.id
        )
      ) {
        throw new Error(
          `${body.asset.assetNumber} was already scanned.`
        );
      }

      const count = assetTokens.filter(
        (entry) =>
          String(entry.asset.inventoryId) ===
          String(requested.inventoryId)
      ).length;

      if (count >= Number(requested.quantity)) {
        throw new Error(
          `All required units of ${requested.name} are already scanned.`
        );
      }

      setAssetTokens((current) => [
        ...current,
        {
          token: normalized,
          asset: body.asset,
        },
      ]);

      setAssetScanValue("");

      setMessage(
        `${body.asset.assetNumber} added to the release.`
      );
    } catch (error) {
      setMessage(error.message);
    } finally {
      scanLock.current = false;
      setBusy(false);
    }
  }

  /*
   * =========================================================
   * RETURN ASSET QR
   * =========================================================
   */

  async function lookupReturnAsset(token) {
    const normalized = String(token ?? "").trim();

    if (
      !normalized ||
      scanLock.current ||
      !returnRequest
    ) {
      return;
    }

    scanLock.current = true;
    setBusy(true);
    setMessage("");

    try {
      const response = await authenticatedFetch(
        "/api/qr/assets/lookup",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            token: normalized,
          }),
        }
      );

      const body = await response.json();

      if (!response.ok) {
        throw new Error(
          body.message || "Unable to read this asset QR."
        );
      }

      const requested = returnRequest.items.find(
        (item) =>
          String(item.inventoryId) ===
            String(body.asset.inventoryId) &&
          item.trackingType === "serialized"
      );

      if (!requested) {
        throw new Error(
          `${body.asset.assetNumber} is not a serialized item in this return.`
        );
      }

      if (
        returnAssets.some(
          (entry) => entry.asset.id === body.asset.id
        )
      ) {
        throw new Error(
          `${body.asset.assetNumber} was already scanned.`
        );
      }

      if (
        missingAssets.some(
          (entry) => entry.assetId === body.asset.id
        )
      ) {
        throw new Error(
          `${body.asset.assetNumber} is currently marked as missing. Undo that report before scanning it as returned.`
        );
      }

      const count =
        returnAssets.filter(
          (entry) =>
            String(entry.asset.inventoryId) ===
            String(requested.inventoryId)
        ).length +
        missingAssets.filter(
          (entry) =>
            String(entry.inventoryId) ===
            String(requested.inventoryId)
        ).length;

      if (
        count >=
        Number(requested.outstandingQuantity)
      ) {
        throw new Error(
          `All outstanding units of ${requested.name} are already scanned.`
        );
      }

      setReturnAssets((current) => [
        ...current,
        {
          token: normalized,
          asset: body.asset,
          condition: "good",
          conditionNote: "",
        },
      ]);

      setAssetScanValue("");

      setMessage(
        `${body.asset.assetNumber} added to the return.`
      );
    } catch (error) {
      setMessage(error.message);
    } finally {
      scanLock.current = false;
      setBusy(false);
    }
  }

  /*
   * =========================================================
   * REPORT MISSING ASSET
   * =========================================================
   */

  async function reportMissing(asset, inventoryId) {
    if (
      returnAssets.some(
        (entry) => entry.asset.id === asset.id
      )
    ) {
      setMessage(
        `${asset.assetNumber} is already scanned as returned.`
      );
      return;
    }

    if (
      missingAssets.some(
        (entry) => entry.assetId === asset.id
      )
    ) {
      return;
    }

    const reason = await prompt(
      `Explain why ${asset.assetNumber} is being reported missing:`
    );

    if (!reason) return;

    if (
      reason.length < 5 ||
      reason.length > 500
    ) {
      setMessage(
        "The missing-asset reason must contain 5 to 500 characters."
      );
      return;
    }

    if (
      !await confirm(
        `Report ${asset.assetNumber} as missing? This will create an audited incident.`,
        { danger: true }
      )
    ) {
      return;
    }

    setMissingAssets((current) => [
      ...current,
      {
        assetId: asset.id,
        assetNumber: asset.assetNumber,
        inventoryId,
        reason,
      },
    ]);

    setMessage(
      `${asset.assetNumber} marked for missing-asset incident reporting.`
    );
  }

  /*
   * =========================================================
   * CAMERA START
   * =========================================================
   */

  async function startCamera() {
    setMessage("");

    try {
      const { Html5Qrcode } =
        await import("html5-qrcode");

      const available =
        await Html5Qrcode.getCameras();

      setCameras(available);

      if (
        available.length > 1 &&
        !cameraId
      ) {
        setCameraId(
          available.find((camera) =>
            /back|rear|environment/i.test(
              camera.label
            )
          )?.id || available[0].id
        );

        setMessage(
          "Choose the camera you want to use, then click the camera button again."
        );

        return;
      }

      const selected =
        cameraId ||
        available.find((camera) =>
          /back|rear|environment/i.test(
            camera.label
          )
        )?.id ||
        available[0]?.id;

      if (!selected) {
        throw new Error(
          "No camera was detected on this device."
        );
      }

      setCameraId(selected);

      const instance =
        new Html5Qrcode("account-qr-reader");

      scanner.current = instance;

      await instance.start(
        selected,
        {
          fps: 10,
          qrbox: {
            width: 240,
            height: 240,
          },
        },
        (text) => lookup(text),
        () => {}
      );

      setCameraActive(true);
    } catch (error) {
      const current = scanner.current;

      scanner.current = null;

      if (current?.isScanning) {
        await current.stop().catch(() => {});
      }

      await current?.clear().catch(() => {});

      setMessage(
        error?.message ||
          "Camera could not be started. Allow camera access or use the scanner input."
      );
    }
  }

  /*
   * =========================================================
   * PHONE PAIRING
   * =========================================================
   */

  async function createPairing() {
    setBusy(true);
    setMessage("");
    setResult(null);

    try {
      const response = await authenticatedFetch(
        "/api/qr/pairings",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            mode,
          }),
        }
      );

      const body = await response.json();

      if (!response.ok) {
        throw new Error(
          body.message ||
            "Unable to create phone pairing."
        );
      }

      const url =
        `${window.location.origin}/admin/scan/mobile?pair=` +
        encodeURIComponent(body.pairToken);

      setPairing(body);

      setPairingImage(
        await QRCode.toDataURL(url, {
          width: 300,
          margin: 2,
          errorCorrectionLevel: "M",
        })
      );
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function closePairing() {
    if (pairing?.id) {
      await authenticatedFetch(
        `/api/qr/pairings/${pairing.id}`,
        {
          method: "DELETE",
        }
      ).catch(() => {});
    }

    setPairing(null);
    setPairingImage("");
  }

  /*
   * =========================================================
   * CLAIM / RELEASE
   * =========================================================
   */

  async function release() {
    if (
      !result ||
      !verified ||
      scanLock.current
    ) {
      return;
    }

    scanLock.current = true;
    setBusy(true);
    setMessage("");

    try {
      const response =
        await authenticatedFetch(
          `/api/borrowings/${result.request.id}/status`,
          {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              status: "Borrowed",

              // QR claim has a claim ticket.
              // Manual claim intentionally does not.
              claimToken:
                transactionMethod === "qr"
                  ? result.claimToken
                  : null,

              identityVerified: true,

              transactionSource: transactionMethod,

              manualReason:
                transactionMethod === "manual"
                  ? manualReason.trim()
                  : undefined,

              assetTokens:
                assetTokens.map(
                  (entry) => entry.token
                ),
            }),
          }
        );

      const body = await response.json();

      if (!response.ok) {
        throw new Error(
          body.message ||
            "Unable to release the items."
        );
      }

      setResult(null);
      setVerified(false);
      setManualReason("");
      setAssetTokens([]);

      if (transactionMethod === "manual") {
        await loadManualTransactions();
      }

      setMessage(
        "Items released successfully. The borrowing deadline is now being tracked."
      );
    } catch (error) {
      setMessage(error.message);
    } finally {
      scanLock.current = false;
      setBusy(false);
    }
  }

  /*
   * =========================================================
   * CHANGE OVERALL METHOD
   * =========================================================
   */

  async function changeTransactionMethod(nextMethod) {
    if (
      nextMethod === transactionMethod
    ) {
      return;
    }

    await stopCamera();
    await closePairing();

    clearResult();

    setTransactionMethod(nextMethod);
    setManualSearch("");
    setMessage("");
  }

  /*
   * =========================================================
   * CHANGE CLAIM / RETURN
   * =========================================================
   */

  async function changeMode(nextMode) {
    if (nextMode === mode) return;

    await stopCamera();
    await closePairing();

    clearResult();

    setMode(nextMode);
    setManualSearch("");
    setMessage("");
  }

  /*
   * =========================================================
   * SUBMIT RETURN
   * =========================================================
   */

  async function submitReturn(event) {
    event.preventDefault();

    if (
      !returnRequest ||
      !returnForm ||
      scanLock.current
    ) {
      setMessage(
        "Return submission was blocked before sending the request."
      );
      return;
    }

    const exceeded =
      returnForm.items.find(
        (item) =>
          Number(item.goodQuantity || 0) +
            Number(item.damagedQuantity || 0) +
            Number(item.missingQuantity || 0) >
          Number(item.outstandingQuantity || 0)
      );

    if (exceeded) {
      setMessage(
        `Entered quantities exceed the outstanding units for ${exceeded.name}.`
      );
      return;
    }

    const missingNote =
      returnForm.items.find(
        (item) =>
          (
            Number(item.damagedQuantity || 0) >
              0 ||
            Number(item.missingQuantity || 0) >
              0
          ) &&
          String(
            item.conditionNote || ""
          ).trim().length < 5
      );

    if (missingNote) {
      setMessage(
        `Add a condition note of at least 5 characters for damaged or missing units of ${missingNote.name}.`
      );
      return;
    }

    const damagedSerializedAsset =
      returnAssets.find(
        (entry) =>
          entry.condition === "damaged" &&
          String(
            entry.conditionNote || ""
          ).trim().length < 5
      );

    if (damagedSerializedAsset) {
      setMessage(
        `Add a condition note of at least 5 characters for damaged asset ${damagedSerializedAsset.asset.assetNumber}.`
      );
      return;
    }

    const invalidMissingAsset =
      missingAssets.find(
        (entry) =>
          String(
            entry.reason || ""
          ).trim().length < 5
      );

    if (invalidMissingAsset) {
      setMessage(
        `Add a missing-asset reason of at least 5 characters for ${invalidMissingAsset.assetNumber}.`
      );
      return;
    }

    const normalAccounted =
      returnForm.items.reduce(
        (sum, item) => {
          const requested =
            returnRequest.items.find(
              (entry) =>
                String(
                  entry.inventoryId
                ) ===
                String(
                  item.inventoryId
                )
            );

          if (
            requested?.trackingType ===
            "serialized"
          ) {
            return sum;
          }

          return (
            sum +
            Number(
              item.goodQuantity || 0
            ) +
            Number(
              item.damagedQuantity || 0
            ) +
            Number(
              item.missingQuantity || 0
            )
          );
        },
        0
      );

    const serializedAccounted =
      returnAssets.length +
      missingAssets.length;

    const accounted =
      normalAccounted +
      serializedAccounted;

    if (!accounted) {
      setMessage(
        "Enter at least one returned, damaged, or missing unit."
      );
      return;
    }

    scanLock.current = true;
    setBusy(true);
    setMessage("");

    try {
      const serializedCounts =
        new Map();

      for (const asset of returnAssets) {
        const key = String(
          asset.asset.inventoryId
        );

        const counts =
          serializedCounts.get(key) || {
            good: 0,
            damaged: 0,
            missing: 0,
          };

        if (
          asset.condition ===
          "damaged"
        ) {
          counts.damaged += 1;
        } else {
          counts.good += 1;
        }

        serializedCounts.set(
          key,
          counts
        );
      }

      for (const asset of missingAssets) {
        const key = String(
          asset.inventoryId
        );

        const counts =
          serializedCounts.get(key) || {
            good: 0,
            damaged: 0,
            missing: 0,
          };

        counts.missing =
          (counts.missing || 0) + 1;

        serializedCounts.set(
          key,
          counts
        );
      }

      const submission = {
      ...returnForm,

      transactionSource:
        transactionMethod === "manual"
          ? "manual_return"
          : "qr_return",

      // Proof from the QR lookup that this borrower's card was scanned.
      returnToken:
        transactionMethod === "manual"
          ? undefined
          : result?.returnToken,

        items: returnForm.items.map(
          (item) => {
            const requested =
              returnRequest.items.find(
                (entry) =>
                  String(
                    entry.inventoryId
                  ) ===
                  String(
                    item.inventoryId
                  )
              );

            if (
              requested?.trackingType !==
              "serialized"
            ) {
              return {
                ...item,
                goodQuantity:
                  Number(
                    item.goodQuantity || 0
                  ),
                damagedQuantity:
                  Number(
                    item.damagedQuantity ||
                      0
                  ),
                missingQuantity:
                  Number(
                    item.missingQuantity ||
                      0
                  ),
              };
            }

            const counts =
              serializedCounts.get(
                String(
                  item.inventoryId
                )
              ) || {
                good: 0,
                damaged: 0,
                missing: 0,
              };

            return {
              ...item,
              goodQuantity:
                counts.good || 0,
              damagedQuantity:
                counts.damaged || 0,
              missingQuantity:
                counts.missing || 0,
              conditionNote:
                counts.damaged ||
                counts.missing
                  ? "See individual serialized asset incident/condition notes."
                  : "",
            };
          }
        ),

        assets: returnAssets.map(
          ({
            token,
            condition,
            conditionNote,
          }) => ({
            token,
            condition,
            conditionNote:
              conditionNote || "",
          })
        ),

        missingAssets:
          missingAssets.map(
            ({
              assetId,
              reason,
            }) => ({
              assetId,
              reason: String(
                reason || ""
              ).trim(),
            })
          ),
      };

      const response =
        await authenticatedFetch(
          `/api/borrowings/${returnRequest.id}/returns`,
          {
            method: "POST",
            headers: {
              "Content-Type":
                "application/json",
            },
            body: JSON.stringify(
              submission
            ),
          }
        );

      let body = {};

      try {
        body = await response.json();
      } catch {
        body = {};
      }

      if (!response.ok) {
        throw new Error(
          body.reasons?.[0] ||
            body.message ||
            `Unable to record the return. Server returned ${response.status}.`
        );
      }

      setResult(null);
      setReturnRequest(null);
      setReturnForm(null);
      setReturnAssets([]);
      setMissingAssets([]);
      setAssetScanValue("");

      /*
       * Refresh manual transaction list
       * after a successful manual return.
       */
      if (
        transactionMethod ===
        "manual"
      ) {
        await loadManualTransactions();
      }

      setMessage(
        body.complete
          ? "Return completed. All items are accounted for."
          : "Partial return recorded. Outstanding items remain."
      );
    } catch (error) {
      setMessage(
        error?.message ||
          "Unable to record the return."
      );
    } finally {
      scanLock.current = false;
      setBusy(false);
    }
  }

  /*
   * =========================================================
   * HELPERS
   * =========================================================
   */

  function formatDate(value) {
    if (!value) return "—";

    return String(value).slice(0, 10);
  }

  function getRequestStatusClass(status) {
    return String(status || "")
      .toLowerCase()
      .replace(/\s+/g, "-");
  }

  /*
   * =========================================================
   * UI
   * =========================================================
   */

  return (
    <div className="qr-page scan-page">
      <header>
        <div className="page-title-icon">
          <FaQrcode />
        </div>

        <div>
          <h1>Transaction Processing</h1>
          <p>
            Process borrowing claims and returns using
            manual transaction lookup or QR scanning.
          </p>
        </div>
      </header>

      {/* =====================================================
          OVERALL TRANSACTION METHOD
      ====================================================== */}

      <div
        className="transaction-method-tabs"
        role="tablist"
        aria-label="Transaction method"
      >
        <button
          type="button"
          role="tab"
          aria-selected={
            transactionMethod === "manual"
          }
          className={
            transactionMethod === "manual"
              ? "active"
              : ""
          }
          onClick={() =>
            changeTransactionMethod(
              "manual"
            )
          }
        >
          <FaKeyboard />
          Manual Transaction
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={
            transactionMethod === "qr"
          }
          className={
            transactionMethod === "qr"
              ? "active"
              : ""
          }
          onClick={() =>
            changeTransactionMethod(
              "qr"
            )
          }
        >
          <FaQrcode />
          QR Transaction
        </button>
      </div>

      {/* =====================================================
          CLAIM / RETURN
      ====================================================== */}

      <div
        className="scan-mode-tabs"
        role="tablist"
        aria-label="Transaction type"
      >
        <button
          type="button"
          role="tab"
          aria-selected={mode === "claim"}
          className={
            mode === "claim"
              ? "active"
              : ""
          }
          onClick={() =>
            changeMode("claim")
          }
        >
          Claim Items
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={
            mode === "return"
          }
          className={
            mode === "return"
              ? "active"
              : ""
          }
          onClick={() =>
            changeMode("return")
          }
        >
          Return Items
        </button>
      </div>

      {/* =====================================================
          MANUAL TRANSACTION
      ====================================================== */}

      {transactionMethod ===
        "manual" && (
        <section className="manual-transaction-card">
          <div className="manual-transaction-heading">
            <div>
              <span className="scanner-step">
                Manual Processing
              </span>

              <h2>
                {mode === "claim"
                  ? "Select a Borrowing Request"
                  : "Select a Borrowed Transaction"}
              </h2>

              <p>
                {mode === "claim"
                  ? "Search for an approved borrowing request and select the transaction to process."
                  : "Search for a borrowed transaction and select the transaction to process its return."}
              </p>
            </div>

            <div className="manual-transaction-badge">
              <FaKeyboard />
              Manual
            </div>
          </div>

          <div className="manual-transaction-search">
            <FaSearch />

            <input
              type="search"
              value={manualSearch}
              onChange={(event) =>
                setManualSearch(
                  event.target.value
                )
              }
              placeholder={
                mode === "claim"
                  ? "Search BR number, student name, ID, item..."
                  : "Search BR number, borrower, student ID, item..."
              }
            />

            <button
              type="button"
              className="secondary-button"
              onClick={
                loadManualTransactions
              }
              disabled={
                manualLoading
              }
            >
              {manualLoading
                ? "Refreshing..."
                : "Refresh"}
            </button>
          </div>

          {manualLoading ? (
            <div className="manual-transaction-state">
              <span className="manual-loading-spinner" />
              Loading transactions...
            </div>
          ) : filteredManualTransactions.length ===
            0 ? (
            <div className="manual-transaction-empty">
              <FaSearch />

              <strong>
                No transactions found
              </strong>

              <span>
                {manualSearch
                  ? "Try another search term."
                  : mode === "claim"
                    ? "There are no approved borrowing requests ready for manual processing."
                    : "There are no currently borrowed transactions available for return."}
              </span>
            </div>
          ) : (
            <div className="manual-transaction-list">
              {filteredManualTransactions.map(
                (request) => {
                  const overdue =
                    Boolean(
                      request.overdue
                    );

                  const items =
                    request.items || [];

                  return (
                    <button
                      type="button"
                      className="manual-transaction-row"
                      key={request.id}
                      onClick={() =>
                        selectManualTransaction(
                          request
                        )
                      }
                    >
                      <div className="manual-transaction-main">
                        <strong>
                          BR-
                          {String(
                            request.id
                          ).padStart(
                            3,
                            "0"
                          )}
                        </strong>

                        <span>
                          {request.studentName ||
                            request.borrowerName ||
                            "Unknown borrower"}
                        </span>

                        <small>
                          {request.studentId ||
                            request.borrowerId ||
                            "No student ID"}
                        </small>
                      </div>

                      <div className="manual-transaction-items">
                        <span>
                          {items.length}{" "}
                          item
                          {items.length !==
                          1
                            ? "s"
                            : ""}
                        </span>

                        <small>
                          {items
                            .map(
                              (item) =>
                                `${item.name} ×${item.outstandingQuantity ?? item.quantity ?? 0}`
                            )
                            .join(
                              ", "
                            )}
                        </small>
                      </div>

                      <div className="manual-transaction-dates">
                        <span>
                          Borrowed
                        </span>

                        <strong>
                          {formatDate(
                            request.borrowDate
                          )}
                        </strong>

                        <span>
                          Due
                        </span>

                        <strong
                          className={
                            overdue
                              ? "overdue-text"
                              : ""
                          }
                        >
                          {formatDate(
                            request.returnDate
                          )}
                        </strong>
                      </div>

                      <div className="manual-transaction-action">
                        {overdue && (
                          <em className="manual-overdue-badge">
                            Overdue
                          </em>
                        )}

                        <span>
                          {mode ===
                          "claim"
                            ? "Process Claim"
                            : "Process Return"}
                        </span>
                      </div>
                    </button>
                  );
                }
              )}
            </div>
          )}
        </section>
      )}

      {/* =====================================================
          QR TRANSACTION
      ====================================================== */}

      {transactionMethod ===
        "qr" && (
        <section className="scanner-card">
          <div className="scanner-card-heading">
            <div>
              <span className="scanner-step">
                QR Transaction
              </span>

              <h2>
                Scan the borrower&apos;s
                account QR
              </h2>

              <p>
                Use this computer&apos;s
                camera, pair a phone, or
                use a USB scanner.
              </p>
            </div>

            <div className="scanner-mode-badge">
              <FaQrcode />
              {mode === "return"
                ? "Return mode"
                : "Claim mode"}
            </div>
          </div>

          <div
            className={`camera-frame desktop-camera-frame ${
              cameraActive
                ? "active"
                : ""
            }`}
          >
            <div
              id="account-qr-reader"
              className="camera-reader"
            />

            {!cameraActive && (
              <div className="camera-placeholder">
                <div
                  className="camera-icon"
                  aria-hidden="true"
                >
                  <FaCamera />
                </div>

                <strong>
                  Camera preview
                </strong>

                <span>
                  Select a scanning option
                  below to begin
                </span>
              </div>
            )}
          </div>

          {cameras.length > 1 &&
            !cameraActive && (
              <label>
                Camera

                <select
                  value={cameraId}
                  onChange={(event) =>
                    setCameraId(
                      event.target.value
                    )
                  }
                >
                  {cameras.map(
                    (camera) => (
                      <option
                        key={camera.id}
                        value={
                          camera.id
                        }
                      >
                        {camera.label ||
                          "Camera"}
                      </option>
                    )
                  )}
                </select>
              </label>
            )}

          <div className="scanner-actions">
            {!cameraActive ? (
              <button
                type="button"
                onClick={
                  startCamera
                }
                disabled={busy}
              >
                <FaCamera />
                Use This Device&apos;s
                Camera
              </button>
            ) : (
              <button
                type="button"
                onClick={
                  stopCamera
                }
              >
                Stop Camera
              </button>
            )}

            {!pairing && (
              <button
                type="button"
                className="secondary-button"
                onClick={
                  createPairing
                }
                disabled={busy}
              >
                <FaMobileAlt />
                Use Phone as Scanner
              </button>
            )}
          </div>

          {pairing && (
            <div className="pairing-panel">
              <h2>
                Pair a phone
              </h2>

              <p>
                Scan this code with a
                phone signed in to the
                same staff account. It
                will scan an account for{" "}
                {mode === "return"
                  ? "return processing"
                  : "item claiming"}
                . The pairing expires in
                five minutes.
              </p>

              {pairingImage && (
                <img
                  src={pairingImage}
                  alt="Temporary phone scanner pairing QR"
                />
              )}

              <p className="pairing-state">
                {pairing.status ===
                "connected"
                  ? "Phone connected. Waiting for an account QR scan…"
                  : "Waiting for the phone to connect…"}
              </p>

              <button
                type="button"
                className="secondary-button"
                onClick={
                  closePairing
                }
              >
                Disconnect Phone
              </button>
            </div>
          )}

          <form
            onSubmit={(event) => {
              event.preventDefault();
              lookup(scanValue);
            }}
          >
            <label>
              <span className="input-label-with-icon">
                <FaUsb />
                USB scanner or manual
                token
              </span>

              <input
                ref={focusWithoutScrolling}
                autoComplete="off"
                value={scanValue}
                onChange={(event) =>
                  setScanValue(
                    event.target.value
                  )
                }
                placeholder="Scan while this field is focused"
              />
            </label>

            <button
              type="submit"
              disabled={
                busy ||
                !scanValue.trim()
              }
            >
              {busy
                ? "Checking..."
                : mode === "return"
                  ? "Find Borrowed Items"
                  : "Find Ready Request"}
            </button>
          </form>

          {message && (
            <div
              className={
                /^(Items released|Return completed|Partial return|Account QR received|.* added to)/.test(
                  message
                )
                  ? "qr-feedback success"
                  : "qr-feedback error"
              }
            >
              {/^(Items released|Return completed|Partial return|Account QR received|.* added to)/.test(
                message
              ) && (
                <FaCheckCircle />
              )}

              <span>
                {message}
              </span>
            </div>
          )}
        </section>
      )}

      {/* =====================================================
          CLAIM RESULT
      ====================================================== */}

      {result &&
        result.mode !==
          "return" && (
          <div className="transaction-result-overlay">
            <section
              className="claim-card transaction-result-dialog"
              role="dialog"
              aria-modal="true"
              aria-label="Borrowing request"
            >
              <div className="result-dialog-top">
                <span className="result-status ready">
                  <FaCheckCircle />

                  {result.manual
                    ? "Transaction selected"
                    : "Verified request"}
                </span>

                <button
                  type="button"
                  className="result-close"
                  onClick={
                    clearResult
                  }
                  aria-label="Close request"
                >
                  <FaTimes />
                </button>
              </div>

              <h2>
                {result.manual
                  ? "Process Claim"
                  : "Ready for Claim"}{" "}
                · BR-
                {String(
                  result.request.id
                ).padStart(3, "0")}
              </h2>

              <dl>
                <div>
                  <dt>
                    Borrower
                  </dt>

                  <dd>
                    {
                      result.borrower
                        .fullName
                    }
                  </dd>
                </div>

                <div>
                  <dt>
                    Student ID
                  </dt>

                  <dd>
                    {result.borrower
                      .studentId ||
                      "Not applicable"}
                  </dd>
                </div>

                <div>
                  <dt>
                    Borrow date
                  </dt>

                  <dd>
                    {formatDate(
                      result.request
                        .borrowDate
                    )}
                  </dd>
                </div>

                <div>
                  <dt>
                    Deadline
                  </dt>

                  <dd>
                    {formatDate(
                      result.request
                        .returnDate
                    )}
                  </dd>
                </div>
              </dl>

              {result.manual && (
                <div className="manual-selection-notice">
                  <FaKeyboard />

                  <span>
                    This transaction was
                    selected manually.
                  </span>
                </div>
              )}

              <div className="result-section-heading">
                <div>
                  <span className="scanner-step">
                    Step 2
                  </span>

                  <h3>
                    Items to release
                  </h3>
                </div>

                <span>
                  {result.request.items.reduce(
                    (
                      sum,
                      item
                    ) =>
                      sum +
                      Number(
                        item.quantity
                      ),
                    0
                  )}{" "}
                  total units
                </span>
              </div>

              <ul className="request-item-list">
                {result.request.items.map(
                  (item) => (
                    <li
                      key={
                        item.inventoryId
                      }
                    >
                      <span>
                        <strong>
                          {item.name}
                        </strong>

                        <small>
                          {item.trackingType ===
                          "serialized"
                            ? "Individual asset scan required"
                            : "Bulk quantity"}
                        </small>
                      </span>

                      <b>
                        ×{" "}
                        {item.quantity}
                      </b>
                    </li>
                  )
                )}
              </ul>

              {result.request.items.some(
                (item) =>
                  item.trackingType ===
                  "serialized"
              ) && (
                <div className="serialized-scan-panel">
                  <h3>
                    Scan Serialized
                    Assets
                  </h3>

                  <p>
                    Scan every physical
                    unit required by this
                    request.
                  </p>

                  <form
                    onSubmit={(
                      event
                    ) => {
                      event.preventDefault();
                      lookupAsset(
                        assetScanValue
                      );
                    }}
                  >
                    <input
                      autoComplete="off"
                      value={
                        assetScanValue
                      }
                      onChange={(
                        event
                      ) =>
                        setAssetScanValue(
                          event.target
                            .value
                        )
                      }
                      placeholder="Scan an asset QR"
                    />

                    <button
                      disabled={
                        busy ||
                        !assetScanValue.trim()
                      }
                    >
                      Add Asset
                    </button>
                  </form>

                  {result.request.items
                    .filter(
                      (item) =>
                        item.trackingType ===
                        "serialized"
                    )
                    .map((item) => {
                      const scanned =
                        assetTokens.filter(
                          (entry) =>
                            String(
                              entry.asset
                                .inventoryId
                            ) ===
                            String(
                              item.inventoryId
                            )
                        );

                      return (
                        <div
                          className="serialized-requirement"
                          key={
                            item.inventoryId
                          }
                        >
                          <strong>
                            {item.name}:{" "}
                            {
                              scanned.length
                            }
                            /
                            {
                              item.quantity
                            }
                          </strong>

                          {scanned.map(
                            (
                              entry
                            ) => (
                              <span
                                key={
                                  entry
                                    .asset
                                    .id
                                }
                              >
                                {
                                  entry
                                    .asset
                                    .assetNumber
                                }

                                <button
                                  type="button"
                                  onClick={() =>
                                    setAssetTokens(
                                      (
                                        current
                                      ) =>
                                        current.filter(
                                          (
                                            value
                                          ) =>
                                            value
                                              .asset
                                              .id !==
                                            entry
                                              .asset
                                              .id
                                        )
                                    )
                                  }
                                >
                                  Remove
                                </button>
                              </span>
                            )
                          )}
                        </div>
                      );
                    })}
                </div>
              )}

              <div className="request-purpose">
                <span>
                  Purpose
                </span>

                <p>
                  {result.request
                    .purpose ||
                    "—"}
                </p>
              </div>

              <label className="identity-check">
                <input
                  type="checkbox"
                  checked={verified}
                  onChange={(
                    event
                  ) =>
                    setVerified(
                      event.target
                        .checked
                    )
                  }
                />

                I compared the displayed
                borrower information with
                their school ID.
              </label>

              {transactionMethod === "manual" && (
                <label className="manual-release-reason">
                  Why release without the borrower&apos;s QR?
                  <textarea
                    rows={2}
                    required
                    minLength={5}
                    maxLength={500}
                    value={manualReason}
                    onChange={(event) =>
                      setManualReason(
                        event.target.value
                      )
                    }
                    placeholder="For example: student forgot their QR card; identity checked with school ID."
                  />
                  <small>
                    Recorded on the receipt and
                    sent to the Custodian Head.
                  </small>
                </label>
              )}

              <button
                type="button"
                className="release-button"
                disabled={
                  !verified ||
                  busy ||
                  (transactionMethod === "manual" &&
                    manualReason.trim().length < 5) ||
                  result.request.items.some(
                    (item) =>
                      item.trackingType ===
                        "serialized" &&
                      assetTokens.filter(
                        (entry) =>
                          String(
                            entry.asset
                              .inventoryId
                          ) ===
                          String(
                            item.inventoryId
                          )
                      ).length !==
                        Number(
                          item.quantity
                        )
                  )
                }
                onClick={release}
              >
                {busy
                  ? "Rechecking inventory..."
                  : "Release Items"}
              </button>
            </section>
          </div>
        )}

      {/* =====================================================
          RETURN RESULT
      ====================================================== */}

      {result?.mode ===
        "return" && (
        <div className="transaction-result-overlay">
          <section
            className="claim-card return-scan-card transaction-result-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Process borrowing return"
          >
            <div className="result-dialog-top">
              <span className="result-status return">
                <FaCheckCircle />

                {result.manual
                  ? "Transaction selected"
                  : "Borrower verified"}
              </span>

              <button
                type="button"
                className="result-close"
                onClick={
                  clearResult
                }
                aria-label="Close return"
              >
                <FaTimes />
              </button>
            </div>

            <h2>
              Process Return
            </h2>

            <p>
              <strong>
                Borrower:
              </strong>{" "}
              {result.borrower
                .fullName}{" "}
              ·{" "}
              {result.borrower
                .studentId ||
                "No student ID"}
            </p>

            {result.manual && (
              <div className="manual-selection-notice">
                <FaKeyboard />

                <span>
                  This transaction was
                  selected manually.
                </span>
              </div>
            )}

            {result.requests?.length >
              1 && (
              <fieldset className="return-request-picker">
                <legend>
                  <span className="scanner-step">
                    Step 2
                  </span>{" "}
                  Choose the transaction
                  being returned
                </legend>

                <p>
                  This borrower has{" "}
                  {
                    result.requests
                      .length
                  }{" "}
                  active borrowings.
                  Confirm the request ID
                  and items before
                  continuing.
                </p>

                <div>
                  {result.requests.map(
                    (request) => {
                      const selected =
                        String(
                          returnRequest?.id
                        ) ===
                        String(
                          request.id
                        );

                      const outstanding =
                        request.items.filter(
                          (item) =>
                            Number(
                              item.outstandingQuantity
                            ) > 0
                        );

                      return (
                        <button
                          type="button"
                          className={
                            selected
                              ? "selected"
                              : ""
                          }
                          aria-pressed={
                            selected
                          }
                          key={
                            request.id
                          }
                          onClick={() =>
                            selectReturnRequest(
                              request
                            )
                          }
                        >
                          <span>
                            <strong>
                              BR-
                              {String(
                                request.id
                              ).padStart(
                                3,
                                "0"
                              )}
                            </strong>

                            <small>
                              {formatDate(
                                request.borrowDate
                              )}{" "}
                              to{" "}
                              {formatDate(
                                request.returnDate
                              )}
                            </small>
                          </span>

                          <span className="return-request-items">
                            {outstanding
                              .map(
                                (
                                  item
                                ) =>
                                  `${item.name} ×${item.outstandingQuantity}`
                              )
                              .join(
                                ", "
                              )}
                          </span>

                          <b>
                            {selected
                              ? "Selected"
                              : "Choose"}
                          </b>
                        </button>
                      );
                    }
                  )}
                </div>
              </fieldset>
            )}

            {returnRequest &&
              returnForm && (
                <form
                  className="qr-return-form"
                  onSubmit={
                    submitReturn
                  }
                  noValidate
                >
                  <div className="return-summary">
                    <span>
                      BR-
                      {String(
                        returnRequest.id
                      ).padStart(
                        3,
                        "0"
                      )}
                    </span>

                    <span>
                      Due{" "}
                      {formatDate(
                        returnRequest.returnDate
                      )}
                    </span>
                  </div>

                  {returnRequest.items.some(
                    (item) =>
                      item.trackingType ===
                      "serialized"
                  ) && (
                    <div className="serialized-scan-panel">
                      <h3>
                        Scan Returned
                        Assets
                      </h3>

                      <div className="serialized-return-input">
                        <input
                          value={
                            assetScanValue
                          }
                          onChange={(
                            event
                          ) =>
                            setAssetScanValue(
                              event.target
                                .value
                            )
                          }
                          placeholder="Scan an asset QR"
                        />

                        <button
                          type="button"
                          onClick={() =>
                            lookupReturnAsset(
                              assetScanValue
                            )
                          }
                          disabled={
                            !assetScanValue.trim() ||
                            busy
                          }
                        >
                          Add Asset
                        </button>
                      </div>

                      {returnAssets.map(
                        (
                          entry,
                          assetIndex
                        ) => (
                          <div
                            className="serialized-return-row"
                            key={
                              entry.asset
                                .id
                            }
                          >
                            <strong>
                              {
                                entry
                                  .asset
                                  .assetNumber
                              }
                            </strong>

                            <select
                              value={
                                entry.condition
                              }
                              onChange={(
                                event
                              ) =>
                                setReturnAssets(
                                  (
                                    current
                                  ) =>
                                    current.map(
                                      (
                                        value,
                                        index
                                      ) =>
                                        index ===
                                        assetIndex
                                          ? {
                                              ...value,
                                              condition:
                                                event
                                                  .target
                                                  .value,
                                            }
                                          : value
                                    )
                                )
                              }
                            >
                              <option value="good">
                                Good
                              </option>

                              <option value="fair">
                                Fair
                              </option>

                              <option value="damaged">
                                Damaged
                              </option>
                            </select>

                            {entry.condition ===
                              "damaged" && (
                              <input
                                minLength="5"
                                maxLength="500"
                                value={
                                  entry.conditionNote
                                }
                                placeholder="Damage details (at least 5 characters)"
                                onChange={(
                                  event
                                ) =>
                                  setReturnAssets(
                                    (
                                      current
                                    ) =>
                                      current.map(
                                        (
                                          value,
                                          index
                                        ) =>
                                          index ===
                                          assetIndex
                                            ? {
                                                ...value,
                                                conditionNote:
                                                  event
                                                    .target
                                                    .value,
                                              }
                                            : value
                                      )
                                  )
                                }
                              />
                            )}

                            <button
                              type="button"
                              onClick={() =>
                                setReturnAssets(
                                  (
                                    current
                                  ) =>
                                    current.filter(
                                      (
                                        _,
                                        index
                                      ) =>
                                        index !==
                                        assetIndex
                                    )
                                )
                              }
                            >
                              Remove
                            </button>
                          </div>
                        )
                      )}
                    </div>
                  )}

                  {returnRequest.items
                    .filter(
                      (item) =>
                        item.trackingType ===
                        "serialized"
                    )
                    .map((item) => (
                      <div
                        className="missing-asset-panel"
                        key={`missing-${item.inventoryId}`}
                      >
                        <h4>
                          {item.name}{" "}
                          assigned assets
                        </h4>

                        {(item.assets ||
                          []).map(
                          (asset) => {
                            const returned =
                              returnAssets.some(
                                (
                                  entry
                                ) =>
                                  entry
                                    .asset
                                    .id ===
                                  asset.id
                              );

                            const missing =
                              missingAssets.find(
                                (
                                  entry
                                ) =>
                                  entry.assetId ===
                                  asset.id
                              );

                            return (
                              <div
                                key={
                                  asset.id
                                }
                              >
                                <span>
                                  {
                                    asset.assetNumber
                                  }

                                  {asset.serialNumber
                                    ? ` · ${asset.serialNumber}`
                                    : ""}
                                </span>

                                {returned ? (
                                  <em>
                                    Scanned for return
                                  </em>
                                ) : missing ? (
                                  <>
                                    <em>
                                      Missing
                                      incident
                                      pending
                                    </em>

                                    <button
                                      type="button"
                                      onClick={() =>
                                        setMissingAssets(
                                          (
                                            current
                                          ) =>
                                            current.filter(
                                              (
                                                entry
                                              ) =>
                                                entry.assetId !==
                                                asset.id
                                            )
                                        )
                                      }
                                    >
                                      Undo
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    type="button"
                                    className="danger-text"
                                    onClick={() =>
                                      reportMissing(
                                        asset,
                                        item.inventoryId
                                      )
                                    }
                                  >
                                    Report Missing
                                  </button>
                                )}
                              </div>
                            );
                          }
                        )}
                      </div>
                    ))}

                  {returnForm.items.map(
                    (
                      item,
                      index
                    ) => (
                      <section
                        className="qr-return-item"
                        key={
                          item.inventoryId
                        }
                      >
                        <div className="return-item-heading">
                          <strong>
                            {item.name}
                          </strong>

                          <span>
                            {
                              item.outstandingQuantity
                            }{" "}
                            outstanding
                          </span>
                        </div>

                        <div className="return-fields">
                          {[
                            [
                              "goodQuantity",
                              "Good",
                            ],
                            [
                              "damagedQuantity",
                              "Damaged",
                            ],
                            [
                              "missingQuantity",
                              "Missing",
                            ],
                          ].map(
                            ([
                              field,
                              label,
                            ]) => (
                              <label
                                key={
                                  field
                                }
                              >
                                {label}

                                <input
                                  type="number"
                                  min="0"
                                  max={
                                    item.outstandingQuantity
                                  }
                                  disabled={
                                    returnRequest.items.find(
                                      (
                                        entry
                                      ) =>
                                        String(
                                          entry.inventoryId
                                        ) ===
                                        String(
                                          item.inventoryId
                                        )
                                    )?.trackingType ===
                                    "serialized"
                                  }
                                  value={
                                    item[
                                      field
                                    ]
                                  }
                                  onChange={(
                                    event
                                  ) =>
                                    setReturnForm(
                                      (
                                        current
                                      ) => ({
                                        ...current,
                                        items:
                                          current.items.map(
                                            (
                                              entry,
                                              itemIndex
                                            ) =>
                                              itemIndex ===
                                              index
                                                ? {
                                                    ...entry,
                                                    [field]:
                                                      Number(
                                                        event
                                                          .target
                                                          .value
                                                      ),
                                                  }
                                                : entry
                                          ),
                                      })
                                    )
                                  }
                                />
                              </label>
                            )
                          )}
                        </div>

                        <label>
                          Condition note{" "}
                          {(item.damagedQuantity >
                            0 ||
                            item.missingQuantity >
                              0) && (
                            <span className="required-note">
                              Required
                            </span>
                          )}

                          <input
                            maxLength="500"
                            value={
                              item.conditionNote
                            }
                            placeholder="Required for damaged or missing units"
                            onChange={(
                              event
                            ) =>
                              setReturnForm(
                                (
                                  current
                                ) => ({
                                  ...current,
                                  items:
                                    current.items.map(
                                      (
                                        entry,
                                        itemIndex
                                      ) =>
                                        itemIndex ===
                                        index
                                          ? {
                                              ...entry,
                                              conditionNote:
                                                event
                                                  .target
                                                  .value,
                                            }
                                          : entry
                                    ),
                                })
                              )
                            }
                          />
                        </label>
                      </section>
                    )
                  )}

                  <label>
                    Return remarks

                    <textarea
                      rows="3"
                      maxLength="1000"
                      value={
                        returnForm.remarks
                      }
                      onChange={(
                        event
                      ) =>
                        setReturnForm({
                          ...returnForm,
                          remarks:
                            event.target
                              .value,
                        })
                      }
                    />
                  </label>

                  <button
                    className="release-button"
                    type="submit"
                    disabled={busy}
                  >
                    {busy
                      ? "Recording return..."
                      : "Record Return"}
                  </button>
                </form>
              )}
          </section>
        </div>
      )}
    </div>
  );
}
