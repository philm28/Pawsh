import React, { useEffect, useRef, useState } from "react";
import { supabase } from "../lib/supabase";
import { classifyZip, extractZip, normalizeZip } from "../lib/serviceAreaZips";

type Prediction = { description: string; placeId: string };

type CheckResult = {
  withinServiceArea: boolean;
  areaStatus: "in_area" | "extended_area" | "too_far";
  driveMinutes: number | null;
  distanceMiles: number | null;
  formattedAddress: string;
  outOfAreaFee: number | null;
  /** True when the result came from the ZIP-code fallback instead of Google drive time. */
  zipEstimate?: boolean;
  /** True when the ZIP isn't in our fallback lists, so the area still needs a manual check. */
  needsReview?: boolean;
};

interface ServiceAreaCheckerProps {
  onInService?: (result: CheckResult) => void;
  compact?: boolean;
}

const OUT_OF_AREA_FLAT_FEE = 10; // mirrors check-service-area

function newSessionToken() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2);
}

/** Build a service-area result from a typed address + ZIP when Google lookup is down. */
function resultFromZip(fullAddress: string, zip: string): CheckResult {
  const status = classifyZip(zip);
  const base = {
    driveMinutes: null,
    distanceMiles: null,
    formattedAddress: fullAddress,
    zipEstimate: true,
  };
  if (status === "in_area") {
    return { ...base, withinServiceArea: true, areaStatus: "in_area", outOfAreaFee: null };
  }
  if (status === "extended_area") {
    return { ...base, withinServiceArea: false, areaStatus: "extended_area", outOfAreaFee: OUT_OF_AREA_FLAT_FEE };
  }
  if (status === "too_far") {
    return { ...base, withinServiceArea: false, areaStatus: "too_far", outOfAreaFee: null };
  }
  // Unlisted DFW-area ZIP (or no usable ZIP): don't lock the person out. Let them
  // continue and flag it so Emma confirms the service area by hand.
  return { ...base, withinServiceArea: true, areaStatus: "in_area", outOfAreaFee: null, needsReview: true };
}

export default function ServiceAreaChecker({ onInService, compact = false }: ServiceAreaCheckerProps) {
  const [query, setQuery] = useState("");
  const [predictions, setPredictions] = useState<Prediction[]>([]);
  const [showDropdown, setShowDropdown] = useState(false);
  const [predictionsLoading, setPredictionsLoading] = useState(false);
  const [selected, setSelected] = useState<Prediction | null>(null);
  const sessionTokenRef = useRef(newSessionToken());

  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CheckResult | null>(null);

  // Manual-entry fallback, used when address lookup is unavailable.
  const [lookupUnavailable, setLookupUnavailable] = useState(false);
  const [manualMode, setManualMode] = useState(false);
  const [manualAddress, setManualAddress] = useState("");
  const [manualZip, setManualZip] = useState("");

  const [requestForm, setRequestForm] = useState({ fullName: "", email: "", phone: "" });
  const [requestSubmitting, setRequestSubmitting] = useState(false);
  const [requestSubmitted, setRequestSubmitted] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setShowDropdown(false);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, []);

  useEffect(() => {
    if (manualMode) return;
    if (selected && query === selected.description) return;
    if (query.trim().length < 3) {
      setPredictions([]);
      setShowDropdown(false);
      return;
    }

    setPredictionsLoading(true);
    const timeout = setTimeout(async () => {
      let failed = false;
      try {
        const { data, error: fnError } = await supabase.functions.invoke("address-autocomplete", {
          body: { input: query, sessionToken: sessionTokenRef.current },
        });
        if (fnError) {
          console.error("address-autocomplete invoke error:", fnError);
          failed = true;
        }
        if (data?.error) {
          console.error("address-autocomplete returned an error:", data.error);
          failed = true;
        }
        setPredictions(data?.predictions ?? []);
      } catch (err) {
        console.error("address-autocomplete threw:", err);
        setPredictions([]);
        failed = true;
      } finally {
        setPredictionsLoading(false);
        if (failed) {
          // Lookup is down: switch to typing the full address + ZIP so nobody is locked out.
          setLookupUnavailable(true);
          setManualAddress((prev) => prev || query);
          setManualZip((prev) => prev || extractZip(query) || "");
          setManualMode(true);
          setShowDropdown(false);
        } else {
          setShowDropdown(true);
        }
      }
    }, 300);

    return () => clearTimeout(timeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, manualMode]);

  const handleSelectPrediction = (p: Prediction) => {
    setSelected(p);
    setQuery(p.description);
    setShowDropdown(false);
    setPredictions([]);
    setResult(null);
    setError(null);
  };

  const handleQueryChange = (value: string) => {
    setQuery(value);
    if (selected && value !== selected.description) {
      setSelected(null);
      setResult(null);
    }
  };

  const startManualMode = () => {
    setManualAddress((prev) => prev || query);
    setManualZip((prev) => prev || extractZip(query) || "");
    setManualMode(true);
    setShowDropdown(false);
    setSelected(null);
    setResult(null);
    setError(null);
  };

  const applyResult = (r: CheckResult) => {
    setResult(r);
    if (r.withinServiceArea) {
      onInService?.(r);
    }
  };

  const handleManualCheck = async (e: React.FormEvent) => {
    e.preventDefault();
    const address = manualAddress.trim();
    const zip = normalizeZip(manualZip) ?? extractZip(address);
    if (address.length < 5) {
      setError("Please enter your full street address.");
      return;
    }
    if (!zip) {
      setError("Please enter a 5-digit ZIP code.");
      return;
    }

    setChecking(true);
    setError(null);
    setResult(null);
    setRequestSubmitted(false);

    const fullAddress = extractZip(address) ? address : `${address}, TX ${zip}`;

    // If Google is working again, prefer the real drive-time check on the typed address.
    let googleResult: CheckResult | null = null;
    try {
      const { data, error: fnError } = await supabase.functions.invoke("check-service-area", {
        body: { address: fullAddress },
      });
      if (!fnError && data && !data.error && data.areaStatus) {
        googleResult = data as CheckResult;
      }
    } catch {
      googleResult = null;
    }

    setChecking(false);
    applyResult(googleResult ?? resultFromZip(fullAddress, zip));
  };

  const handleCheck = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) return;

    setChecking(true);
    setError(null);
    setResult(null);
    setRequestSubmitted(false);

    const { data, error: fnError } = await supabase.functions.invoke("check-service-area", {
      body: { placeId: selected.placeId },
    });

    setChecking(false);
    sessionTokenRef.current = newSessionToken();

    if (fnError || data?.error) {
      // Drive-time check failed (e.g. Google unavailable). Fall back to the ZIP in the picked address.
      const zip = extractZip(selected.description);
      if (zip) {
        applyResult(resultFromZip(selected.description, zip));
        return;
      }
      setManualAddress(selected.description);
      setManualMode(true);
      setLookupUnavailable(true);
      setError("We couldn't check that address automatically. Please enter your full address and ZIP code.");
      return;
    }

    applyResult(data as CheckResult);
  };

  const handleRequestAnyway = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!result) return;

    setRequestSubmitting(true);
    setError(null);

    const { data, error: fnError } = await supabase.functions.invoke("submit-out-of-area-request", {
      body: {
        ...requestForm,
        address: result.formattedAddress,
        driveMinutes: result.driveMinutes,
        distanceMiles: result.distanceMiles,
        outOfAreaFee: result.outOfAreaFee,
      },
    });

    setRequestSubmitting(false);

    if (fnError || data?.error) {
      setError(data?.error || "Could not submit your request. Please try again or contact us directly.");
      return;
    }

    setRequestSubmitted(true);
  };

  const inputClass =
    "w-full px-3.5 py-2.5 rounded-xl border border-gray-200 bg-gray-50 text-sm focus:outline-none focus:ring-2 focus:ring-yellow-400/40 focus:border-yellow-400 transition-all";

  const buttonClass =
    "mt-3 w-full rounded-xl px-5 py-2.5 font-semibold text-[#2B2620] disabled:opacity-50 disabled:cursor-not-allowed transition-opacity hover:opacity-90";

  const manualReady = manualAddress.trim().length >= 5 && !!(normalizeZip(manualZip) ?? extractZip(manualAddress));

  return (
    <div ref={containerRef} className={compact ? "w-full max-w-md" : "w-full max-w-lg mx-auto"}>
      {manualMode ? (
        <form onSubmit={handleManualCheck}>
          {lookupUnavailable && (
            <p className="mb-3 rounded-lg bg-[#FBF1D9] px-3 py-2 text-xs text-[#9C7A3C]">
              Address suggestions aren't available right now, so please type your full address and ZIP code.
            </p>
          )}
          <label htmlFor="pawsh-manual-address" className="block text-sm font-medium text-gray-700 mb-1.5">
            Street address
          </label>
          <input
            id="pawsh-manual-address"
            type="text"
            value={manualAddress}
            onChange={(e) => {
              setManualAddress(e.target.value);
              setResult(null);
            }}
            placeholder="123 Main St, Frisco, TX"
            className={inputClass}
            autoComplete="street-address"
            required
          />
          <label htmlFor="pawsh-manual-zip" className="block text-sm font-medium text-gray-700 mb-1.5 mt-3">
            ZIP code
          </label>
          <input
            id="pawsh-manual-zip"
            type="text"
            inputMode="numeric"
            value={manualZip}
            onChange={(e) => {
              setManualZip(e.target.value.replace(/[^\d-]/g, "").slice(0, 10));
              setResult(null);
            }}
            placeholder="75034"
            className={inputClass}
            autoComplete="postal-code"
            required
          />
          <p className="text-xs text-gray-400 mt-1.5">Enter your full address and ZIP code to continue.</p>

          <button
            type="submit"
            disabled={!manualReady || checking}
            className={buttonClass}
            style={{ backgroundColor: "#E8CB80" }}
          >
            {checking ? "Checking…" : "Check Service Area"}
          </button>

          {!lookupUnavailable && (
            <button
              type="button"
              onClick={() => {
                setManualMode(false);
                setResult(null);
                setError(null);
              }}
              className="mt-2 w-full text-xs font-medium underline"
              style={{ color: "#9C7A3C" }}
            >
              Back to address search
            </button>
          )}
        </form>
      ) : (
        <form onSubmit={handleCheck}>
          <label className="block text-sm font-medium text-gray-700 mb-1.5">Your address</label>
          <div className="relative">
            <input
              type="text"
              value={query}
              onChange={(e) => handleQueryChange(e.target.value)}
              onFocus={() => predictions.length > 0 && setShowDropdown(true)}
              placeholder="Start typing your address…"
              className={inputClass}
              autoComplete="off"
              required
            />

            {showDropdown && (predictionsLoading || predictions.length > 0 || query.trim().length >= 3) && (
              <div className="absolute z-10 mt-1.5 w-full bg-white rounded-xl border border-gray-200 shadow-lg max-h-64 overflow-auto">
                {predictionsLoading && (
                  <div className="px-4 py-3 text-sm text-gray-400">Searching…</div>
                )}
                {!predictionsLoading && predictions.length === 0 && (
                  <div className="px-4 py-3 text-sm text-gray-400">No matching addresses</div>
                )}
                {!predictionsLoading &&
                  predictions.map((p) => (
                    <button
                      key={p.placeId}
                      type="button"
                      onClick={() => handleSelectPrediction(p)}
                      className="w-full text-left px-4 py-2.5 text-sm text-gray-700 hover:bg-[#FBF1D9] transition-colors"
                    >
                      {p.description}
                    </button>
                  ))}
              </div>
            )}
          </div>
          <p className="text-xs text-gray-400 mt-1.5">
            Select your address from the list to continue.{" "}
            <button
              type="button"
              onClick={startManualMode}
              className="font-medium underline"
              style={{ color: "#9C7A3C" }}
            >
              Can't find it? Enter it manually
            </button>
          </p>

          <button
            type="submit"
            disabled={!selected || checking}
            className={buttonClass}
            style={{ backgroundColor: "#E8CB80" }}
          >
            {checking ? "Checking…" : "Check Service Area"}
          </button>
        </form>
      )}

      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}

      {result && result.withinServiceArea && !result.needsReview && (
        <div className="mt-4 rounded-xl bg-green-50 border border-green-200 p-4">
          <p className="font-semibold text-green-800">You're in our service area! 🐾</p>
          <p className="text-sm text-green-700 mt-1">
            {result.zipEstimate || result.driveMinutes == null
              ? `${result.formattedAddress} is in our service area.`
              : `${result.formattedAddress} is about ${result.driveMinutes} min from our home base.`}
          </p>
        </div>
      )}

      {result && result.withinServiceArea && result.needsReview && (
        <div className="mt-4 rounded-xl bg-green-50 border border-green-200 p-4">
          <p className="font-semibold text-green-800">Thanks! We'll confirm your area shortly 🐾</p>
          <p className="text-sm text-green-700 mt-1">
            We couldn't confirm {result.formattedAddress} automatically, so you can continue and
            we'll double-check that we serve your area.
          </p>
        </div>
      )}

      {result && result.areaStatus === "extended_area" && !requestSubmitted && (
        <div className="mt-4 rounded-xl bg-amber-50 border border-amber-200 p-4">
          <p className="font-semibold text-amber-800">You're outside our standard service area</p>
          <p className="text-sm text-amber-700 mt-1">
            {result.zipEstimate || result.driveMinutes == null
              ? `${result.formattedAddress} looks to be just outside our standard service area.`
              : `${result.formattedAddress} is about ${result.driveMinutes} min from our home base (our standard area is 30 min or less).`}{" "}
            We can still come to you for a flat{" "}
            <strong>${result.outOfAreaFee} additional fee per visit</strong> — let us know and
            we'll follow up.
          </p>

          <form onSubmit={handleRequestAnyway} className="mt-3 space-y-2">
            <input
              type="text"
              placeholder="Full name"
              value={requestForm.fullName}
              onChange={(e) => setRequestForm((f) => ({ ...f, fullName: e.target.value }))}
              className="w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm"
              required
            />
            <input
              type="email"
              placeholder="Email"
              value={requestForm.email}
              onChange={(e) => setRequestForm((f) => ({ ...f, email: e.target.value }))}
              className="w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm"
              required
            />
            <input
              type="tel"
              placeholder="Phone (optional)"
              value={requestForm.phone}
              onChange={(e) => setRequestForm((f) => ({ ...f, phone: e.target.value }))}
              className="w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm"
            />
            <button
              type="submit"
              disabled={requestSubmitting}
              className="rounded-xl bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-gray-800 disabled:opacity-60 transition-colors"
            >
              {requestSubmitting ? "Submitting…" : "Request Service Anyway"}
            </button>
          </form>
        </div>
      )}

      {result && result.areaStatus === "too_far" && !requestSubmitted && (
        <div className="mt-4 rounded-xl bg-gray-50 border border-gray-200 p-4">
          <p className="font-semibold text-gray-800">Service isn't available in your area yet</p>
          <p className="text-sm text-gray-600 mt-1">
            {result.zipEstimate || result.driveMinutes == null
              ? `${result.formattedAddress} looks to be outside where we can currently offer service.`
              : `${result.formattedAddress} is about ${result.driveMinutes} min from our home base, which is outside where we can currently offer service.`}{" "}
            Leave your info and we'll reach out if that changes.
          </p>

          <form onSubmit={handleRequestAnyway} className="mt-3 space-y-2">
            <input
              type="text"
              placeholder="Full name"
              value={requestForm.fullName}
              onChange={(e) => setRequestForm((f) => ({ ...f, fullName: e.target.value }))}
              className="w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm"
              required
            />
            <input
              type="email"
              placeholder="Email"
              value={requestForm.email}
              onChange={(e) => setRequestForm((f) => ({ ...f, email: e.target.value }))}
              className="w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm"
              required
            />
            <input
              type="tel"
              placeholder="Phone (optional)"
              value={requestForm.phone}
              onChange={(e) => setRequestForm((f) => ({ ...f, phone: e.target.value }))}
              className="w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm"
            />
            <button
              type="submit"
              disabled={requestSubmitting}
              className="rounded-xl bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-gray-800 disabled:opacity-60 transition-colors"
            >
              {requestSubmitting ? "Submitting…" : "Notify Me When Available"}
            </button>
          </form>
        </div>
      )}

      {requestSubmitted && result?.areaStatus === "extended_area" && (
        <div className="mt-4 rounded-xl bg-blue-50 border border-blue-200 p-4">
          <p className="font-semibold text-blue-800">Thanks — we've got your request!</p>
          <p className="text-sm text-blue-700 mt-1">
            We'll follow up about scheduling and confirming the additional fee for your area.
          </p>
        </div>
      )}

      {requestSubmitted && result?.areaStatus === "too_far" && (
        <div className="mt-4 rounded-xl bg-blue-50 border border-blue-200 p-4">
          <p className="font-semibold text-blue-800">Thanks — you're on the list!</p>
          <p className="text-sm text-blue-700 mt-1">
            We'll reach out if we expand service to your area.
          </p>
        </div>
      )}
    </div>
  );
}
