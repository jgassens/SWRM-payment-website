import React, { useEffect, useMemo, useRef, useState } from "react";
import AdminApp from "./Admin.jsx";
import {
  apiUrl,
  checkoutEndpoint,
  confirmCheckoutEndpoint,
  demoCheckoutEndpoint,
  emailVerificationConfirmEndpoint,
  emailVerificationEndpoint,
  readJson
} from "./api.js";
import { categories, formatCurrency, packages as fallbackPackages, withInventoryDefaults } from "./catalog.js";

const appBase = import.meta.env.BASE_URL || "/";
const logoUrl = `${appBase}assets/swrm-logo.webp`;
// The swrm.org page that hosts the embedded storefront; checkout returns land on this
// app top-level, so the result page offers a way back to the conference site.
const embedHostPageUrl =
  import.meta.env.VITE_EMBED_HOST_PAGE_URL || "https://swrm.org/exposition-%26-grad-fair-1";
const noBoothChoiceId = "no-booth";
const boothAddonIds = new Set(["booth-premium-corner"]);
const commercialBoothChoiceId = "booth-commercial";
const commercialBoothEarlyId = "booth-standard-early";
const commercialBoothRegularId = "booth-standard";
const commercialBoothIds = new Set([commercialBoothEarlyId, commercialBoothRegularId]);
const commercialEarlyBirdEndsAt = new Date(2026, 9, 6).getTime();
// November 8, 2026 at 8:00 AM US Central (CST).
const boothSalesEndAt = Date.UTC(2026, 10, 8, 14);
const finalAcademicBoothId = "booth-academic-grad";
const finalBoothOnly = true;
const menuCategoryIds = ["tiers", "programming", "digital", "meals", "branded", "student"];
const recommendedPackageIds = [
  "meals-coffee-break",
  "branded-lanyards",
  "meals-opening-reception",
  "student-poster-prize",
  "digital-wifi",
  "branded-full-ad"
];

const initialVendor = {
  organization: "",
  contactName: "",
  email: "",
  phone: "",
  website: "",
  notes: ""
};
const demoInventoryStorageKey = "swrm-demo-inventory-v1";
const demoOrderStorageKey = "swrm-demo-last-order-v1";
const pendingDemoOrderStorageKey = "swrm-demo-pending-order-v1";
const demoOrdersStorageKey = "swrm-demo-orders-v1";
const completedDemoOrderIdsStorageKey = "swrm-demo-completed-order-ids-v1";
const registrationNoticeStorageKey = "swrm-registration-notice-ack-v1";
// Production builds leave this unset so real checkout is the default; visitors can still
// opt into the test flow with ?demo=1. Set VITE_FORCE_DEMO_MODE=true only to force the whole
// storefront into demo mode (e.g. a staging deploy that must never take real payments).
const forceDemoMode = String(import.meta.env.VITE_FORCE_DEMO_MODE ?? "").toLowerCase() === "true";
const requiredVendorFields = ["organization", "contactName", "email", "phone"];
const initialEmailVerification = {
  status: "idle",
  email: "",
  verificationId: "",
  code: "",
  token: "",
  message: ""
};

export default function App() {
  const currentRoute = window.location.pathname;
  const params = new URLSearchParams(window.location.search);
  const checkoutResult = params.get("checkout");
  const isDemoMode = forceDemoMode || params.get("demo") === "1";
  const isEmbedMode = detectEmbedMode(params);

  useEffect(() => {
    document.documentElement.classList.toggle("embed-mode", isEmbedMode);
    document.body.classList.toggle("embed-mode", isEmbedMode);

    if (isEmbedMode) {
      try {
        const hostFrame = window.frameElement;
        if (hostFrame) {
          hostFrame.setAttribute("frameborder", "0");
          hostFrame.style.border = "0";
          hostFrame.style.display = "block";
        }
      } catch (error) {
        // Some site builders block iframe access; their embed snippet should also set border:0.
      }
    }

    return () => {
      document.documentElement.classList.remove("embed-mode");
      document.body.classList.remove("embed-mode");
    };
  }, [isEmbedMode]);

  if (currentRoute.endsWith("/admin") || params.get("admin") === "1") {
    return <AdminApp appBase={appBase} Header={ConferenceHeader} />;
  }

  // SWRM 2026 is over and sponsorship sales are closed. Every visitor except the
  // admin page now sees the closed notice; the storefront below is kept only so
  // it can be restored by deleting this line.
  return <SalesClosed isEmbedMode={isEmbedMode} />;

  if (checkoutResult === "success" || currentRoute.endsWith("/success")) {
    return <CheckoutResult status="success" isDemoMode={isDemoMode} isEmbedMode={isEmbedMode} />;
  }

  if (checkoutResult === "cancel" || currentRoute.endsWith("/cancel")) {
    return <CheckoutResult status="cancel" isDemoMode={isDemoMode} isEmbedMode={isEmbedMode} />;
  }

  return <Storefront isDemoMode={isDemoMode} isEmbedMode={isEmbedMode} />;
}

function detectEmbedMode(params) {
  if (
    isTruthyParam(params.get("embed")) ||
    isTruthyParam(params.get("embedded")) ||
    isTruthyParam(params.get("iframe"))
  ) {
    return true;
  }

  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function isTruthyParam(value) {
  return ["1", "true", "yes"].includes(String(value || "").toLowerCase());
}

function storefrontHref({ demo = false, embed = false } = {}) {
  const params = new URLSearchParams();
  if (demo) params.set("demo", "1");
  if (embed) params.set("embed", "1");
  const query = params.toString();
  return query ? appBase + "?" + query : appBase;
}

// Stripe Checkout refuses to initialize inside an iframe (it renders its loading
// skeleton forever), so the embedded storefront has to hand the whole tab to Stripe
// instead of navigating its own frame.
function openStripeCheckout(url) {
  let framed = false;
  try {
    framed = window.self !== window.top;
  } catch {
    framed = true;
  }

  if (!framed) {
    window.location.href = url;
    return "navigated";
  }

  try {
    window.top.location.href = url;
    return "navigated";
  } catch {
    // The host page's iframe sandbox blocks top navigation; fall back to a new tab.
  }

  return window.open(url, "_blank") ? "popup" : "blocked";
}

const checkoutPopupBlockedMessage =
  "The browser blocked the redirect to Stripe. Use the secure checkout button below to continue.";

function checkoutOpenedState(outcome, url) {
  if (outcome === "blocked") {
    return { status: "manual", message: checkoutPopupBlockedMessage, url };
  }
  if (outcome === "popup") {
    return {
      status: "idle",
      message: "Secure Stripe checkout opened in a new tab. Finish payment there."
    };
  }
  // "navigated": this frame is being replaced, so the stuck-loading state is never seen.
  return { status: "loading", message: "" };
}

function Storefront({ isDemoMode, isEmbedMode }) {
  const [activeCategory, setActiveCategory] = useState("recommended");
  const [selectedBoothPath, setSelectedBoothPath] = useState(null);
  const [boothUpgradePrompt, setBoothUpgradePrompt] = useState({ open: false, boothId: null });
  const [baseCatalog, setBaseCatalog] = useState(createInitialCatalog);
  const [demoInventory, setDemoInventory] = useState(() =>
    isDemoMode ? readStoredDemoInventory() : null
  );
  const [catalogState, setCatalogState] = useState({ status: "loading", message: "" });
  const [cart, setCart] = useState([]);
  const [salesClosed, setSalesClosed] = useState(() => Date.now() >= boothSalesEndAt);

  useEffect(() => {
    const timer = window.setTimeout(() => setSalesClosed(true), Math.max(0, boothSalesEndAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, []);
  const [vendor, setVendor] = useState(initialVendor);
  const [emailVerification, setEmailVerification] = useState(initialEmailVerification);
  const [checkoutState, setCheckoutState] = useState({ status: "idle", message: "" });
  const [showRegistrationNotice, setShowRegistrationNotice] = useState(
    () => !readRegistrationNoticeAcknowledged()
  );
  const catalog = useMemo(
    () => (isDemoMode ? applyDemoInventory(baseCatalog, demoInventory) : baseCatalog)
      .filter((item) => !finalBoothOnly || item.id === finalAcademicBoothId),
    [baseCatalog, demoInventory, isDemoMode]
  );

  useEffect(() => {
    if (!isDemoMode) {
      clearDemoSandbox();
      setDemoInventory(null);
    }
  }, [isDemoMode]);

  useEffect(() => {
    let canceled = false;

    async function loadCatalog() {
      try {
        const data = await readJson(await fetch(apiUrl("/api/catalog")));
        if (canceled) return;
        const nextCatalog = data.packages.map(normalizePackage);
        setBaseCatalog(nextCatalog);
        if (isDemoMode) {
          setDemoInventory(ensureStoredDemoInventory(nextCatalog));
        }
        setCatalogState({ status: "ready", message: "" });
      } catch (error) {
        if (canceled) return;
        if (isDemoMode) {
          setDemoInventory(ensureStoredDemoInventory(createInitialCatalog()));
        }
        setCatalogState({
          status: "fallback",
          message: "Live inventory is temporarily unavailable; showing the prospectus catalog."
        });
      }
    }

    loadCatalog();
    return () => {
      canceled = true;
    };
  }, [isDemoMode]);

  const catalogById = useMemo(() => new Map(catalog.map((item) => [item.id, item])), [catalog]);
  const boothPackages = useMemo(
    () => catalog.filter((item) => isPhysicalBooth(item) && item.active !== false),
    [catalog]
  );
  const boothAddonPackages = useMemo(
    () => catalog.filter((item) => isBoothAddon(item) && item.active !== false),
    [catalog]
  );
  const menuCategories = useMemo(
    () => [
      { id: "recommended", label: "Recommended" },
      ...categories.filter((category) => menuCategoryIds.includes(category.id))
    ],
    []
  );
  const visiblePackages = useMemo(
    () => {
      const activePackages = catalog.filter((item) => item.active !== false);
      if (activeCategory === "recommended") {
        const recommended = recommendedPackageIds
          .map((id) => activePackages.find((item) => item.id === id))
          .filter(Boolean);
        return recommended.length > 0
          ? recommended
          : activePackages.filter((item) => menuCategoryIds.includes(item.category)).slice(0, 6);
      }
      return activePackages.filter((item) => item.category === activeCategory);
    },
    [activeCategory, catalog]
  );
  const cartLines = useMemo(
    () =>
      cart
        .filter((line) => line.id === finalAcademicBoothId && line.quantity > 0)
        .slice(0, 1)
        .map((line) => ({ ...line, quantity: 1 }))
        .map((line) => {
          const item = catalogById.get(line.id);
          return item ? { ...line, item } : null;
        })
        .filter(Boolean),
    [cart, catalogById]
  );
  const selectedBoothItem =
    selectedBoothPath && selectedBoothPath !== noBoothChoiceId
      ? catalogById.get(selectedBoothPath)
      : null;
  const selectedBoothQuantity =
    selectedBoothPath && selectedBoothPath !== noBoothChoiceId
      ? cartLines.find((line) => line.id === selectedBoothPath)?.quantity || 0
      : 0;
  const canAddBoothAddOns = Boolean(selectedBoothItem && selectedBoothQuantity > 0);
  const hasBoothPath = Boolean(selectedBoothPath);
  const emailVerified = isEmailVerifiedForVendor(vendor.email, emailVerification);
  const total = cartLines.reduce((sum, line) => sum + line.item.price * line.quantity, 0);
  const cartCount = cartLines.reduce((sum, line) => sum + line.quantity, 0);

  function addToCart(itemId, options = {}) {
    const item = catalogById.get(itemId);
    if (Date.now() >= boothSalesEndAt || itemId !== finalAcademicBoothId || !item || isSoldOut(item)) return;

    setCart((lines) => {
      const nextBoothPath = options.nextBoothPath || selectedBoothPath;
      const scopedLines = options.replaceBooth
        ? lines.filter((line) => !isPhysicalBooth(catalogById.get(line.id) || line.id))
        : lines;
      if (isBoothAddon(item) && physicalBoothQuantity(scopedLines, nextBoothPath) < 1) {
        return scopedLines;
      }
      const existing = scopedLines.find((line) => line.id === itemId);
      const maxQuantity = maxQuantityForCartItem(item, scopedLines, nextBoothPath);
      if (maxQuantity < 1) return scopedLines;
      if (existing) {
        const nextLines = scopedLines.map((line) =>
          line.id === itemId
            ? { ...line, quantity: Math.min(maxQuantity, line.quantity + 1) }
            : line
        );
        return clampBoothAddOns(nextLines, catalogById, nextBoothPath);
      }
      return clampBoothAddOns([...scopedLines, { id: itemId, quantity: 1 }], catalogById, nextBoothPath);
    });
  }

  function chooseBoothPath(choiceId) {
    if (choiceId !== finalAcademicBoothId) return;
    setSelectedBoothPath(choiceId);
    if (choiceId === noBoothChoiceId) {
      setCart((lines) => lines.filter((line) => catalogById.get(line.id)?.category !== "booths"));
      scrollToSponsorMenu();
      return;
    }
    addToCart(choiceId, { replaceBooth: true, nextBoothPath: choiceId });

    // Picking a booth used to auto-scroll straight past the premium/corner upgrade
    // option, so vendors could miss it entirely. Interrupt with an explicit
    // accept/decline prompt instead, unless the addon is already in the cart (carried
    // over from a prior booth choice) or nothing is available to offer.
    const availableAddons = boothAddonPackages.filter((item) => !isSoldOut(item));
    const alreadyHasAddon = cartLines.some((line) => isBoothAddon(line.id) && line.quantity > 0);

    if (availableAddons.length > 0 && !alreadyHasAddon) {
      setBoothUpgradePrompt({ open: true, boothId: choiceId });
    } else {
      scrollToSponsorMenu();
    }
  }

  function declineBoothUpgrade() {
    setBoothUpgradePrompt({ open: false, boothId: null });
    scrollToSponsorMenu();
  }

  function acceptBoothUpgrade(addonId) {
    addToCart(addonId);
    setBoothUpgradePrompt({ open: false, boothId: null });
    scrollToSponsorMenu();
  }

  function scrollToSponsorMenu() {
    window.requestAnimationFrame(() => {
      document.getElementById("sponsorship-menu")?.scrollIntoView({
        behavior: "smooth",
        block: "start"
      });
    });
  }

  function updateQuantity(itemId, change) {
    const item = catalogById.get(itemId);
    const maxQuantity = item ? maxQuantityFor(item) : 99;
    const nextLines = cartLines
      .map((line) =>
        line.id === itemId
          ? { ...line, quantity: Math.max(0, Math.min(maxQuantity, line.quantity + change)) }
          : line
      )
      .filter((line) => line.quantity > 0);
    const nextBoothPath =
      selectedBoothPath === itemId && !nextLines.some((line) => line.id === itemId)
        ? noBoothChoiceId
        : selectedBoothPath;

    setCart(clampBoothAddOns(nextLines, catalogById, nextBoothPath));
    if (selectedBoothPath === itemId && !nextLines.some((line) => line.id === itemId)) {
      setSelectedBoothPath(null);
    }
  }

  function updateVendor(field, value) {
    setVendor((current) => ({ ...current, [field]: value }));
    if (field === "email") {
      setEmailVerification((current) => {
        if (!current.email && !current.token && !current.verificationId) return current;
        if (normalizeEmailValue(value) === current.email) return current;
        return {
          ...initialEmailVerification,
          message: value.trim() ? "Email changed. Send a new verification code." : ""
        };
      });
    }
  }

  function updateEmailVerificationCode(value) {
    const code = value.replace(/\D/g, "").slice(0, 6);
    setEmailVerification((current) => ({ ...current, code }));
  }

  async function requestEmailVerification() {
    const email = vendor.email.trim();
    if (!email) {
      setEmailVerification({
        ...initialEmailVerification,
        status: "error",
        message: "Enter the vendor email address first."
      });
      return;
    }

    setEmailVerification((current) => ({
      ...current,
      status: "sending",
      email: normalizeEmailValue(email),
      verificationId: "",
      token: "",
      message: "Sending verification code..."
    }));

    try {
      const response = await fetch(emailVerificationEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, checkoutMode: isDemoMode ? "demo" : "live" })
      });
      const data = await readJson(response);
      setEmailVerification({
        status: "sent",
        email: normalizeEmailValue(data.email || email),
        verificationId: data.verificationId || "",
        code: data.debugCode || "",
        token: "",
        message: data.debugCode
          ? `Local test code: ${data.debugCode}`
          : `Verification code sent to ${data.email || email}. If you do not see it within a minute, check your spam or junk folder.`
      });
    } catch (error) {
      setEmailVerification({
        ...initialEmailVerification,
        status: "error",
        email: normalizeEmailValue(email),
        message: error.message || "Verification email could not be sent."
      });
    }
  }

  async function confirmEmailVerification() {
    const code = emailVerification.code.trim();
    if (!emailVerification.verificationId || code.length !== 6) {
      setEmailVerification((current) => ({
        ...current,
        status: "error",
        message: "Enter the six-digit verification code."
      }));
      return;
    }

    setEmailVerification((current) => ({
      ...current,
      status: "checking",
      message: "Checking verification code..."
    }));

    try {
      const response = await fetch(emailVerificationConfirmEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: vendor.email,
          verificationId: emailVerification.verificationId,
          code
        })
      });
      const data = await readJson(response);
      setEmailVerification({
        status: "verified",
        email: normalizeEmailValue(data.email || vendor.email),
        verificationId: data.verificationId || emailVerification.verificationId,
        code: "",
        token: data.token || "",
        message: "Email verified for checkout."
      });
    } catch (error) {
      setEmailVerification((current) => ({
        ...current,
        status: "error",
        token: "",
        message: error.message || "Verification code did not work."
      }));
    }
  }

  function acknowledgeRegistrationNotice() {
    writeRegistrationNoticeAcknowledged();
    setShowRegistrationNotice(false);
  }

  async function startCheckout() {
    if (Date.now() >= boothSalesEndAt) {
      setSalesClosed(true);
      return;
    }
    if (cartLines.length !== 1 || cartLines[0].id !== finalAcademicBoothId ||
        cartLines[0].quantity !== 1 || isSoldOut(cartLines[0].item)) {
      setCheckoutState({ status: "error", message: "Select the final Academic / Grad Fair booth before checkout." });
      return;
    }
    if (!emailVerified) {
      setCheckoutState({
        status: "error",
        message: "Verify the vendor email address before checkout."
      });
      return;
    }

    if (isDemoMode) {
      setCheckoutState({ status: "loading", message: "Opening Stripe test Checkout..." });

      try {
        const currentInventory = ensureDemoInventory(
          baseCatalog,
          demoInventory || readStoredDemoInventory()
        );
        reserveDemoInventory(currentInventory, cartLines);
        const demoOrder = createDemoOrder({ cartLines, total, vendor, emailVerification });
        writePendingDemoOrder(demoOrder);

        const response = await fetch(demoCheckoutEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            cart: cartLines.map(({ id, quantity }) => ({ id, quantity })),
            vendor,
            demoOrderId: demoOrder.id,
            embedMode: isEmbedMode,
            emailVerification: checkoutEmailVerificationPayload(emailVerification)
          })
        });
        const data = await readJson(response);

        if (!data.url) {
          throw new Error("Stripe did not return a demo Checkout URL.");
        }

        setCheckoutState(checkoutOpenedState(openStripeCheckout(data.url), data.url));
      } catch (error) {
        clearPendingDemoOrder();
        setCheckoutState({
          status: "error",
          message: error.message || "Demo checkout could not be completed."
        });
      }
      return;
    }

    setCheckoutState({ status: "loading", message: "Creating checkout..." });

    try {
      const response = await fetch(checkoutEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cart: cartLines.map(({ id, quantity }) => ({ id, quantity })),
          vendor,
          embedMode: isEmbedMode,
          emailVerification: checkoutEmailVerificationPayload(emailVerification)
        })
      });
      const data = await readJson(response);

      if (!data.url) {
        throw new Error("Stripe did not return a Checkout URL.");
      }

      setCheckoutState(checkoutOpenedState(openStripeCheckout(data.url), data.url));
    } catch (error) {
      setCheckoutState({
        status: "error",
        message: error.message || "Checkout could not be started."
      });
    }
  }

  return (
    <div className={"app-shell " + (isEmbedMode ? "embed-shell" : "")}>
      {salesClosed ? <SalesClosedDialog /> : null}
      {showRegistrationNotice && !salesClosed ? (
        <RegistrationNoticeDialog onAcknowledge={acknowledgeRegistrationNotice} />
      ) : null}
      {!finalBoothOnly && boothUpgradePrompt.open && !salesClosed ? (
        <BoothUpgradePrompt
          boothItem={catalogById.get(boothUpgradePrompt.boothId)}
          addonPackages={boothAddonPackages.filter((item) => !isSoldOut(item))}
          onAdd={acceptBoothUpgrade}
          onDecline={declineBoothUpgrade}
        />
      ) : null}
      {isEmbedMode ? null : <ConferenceHeader cartCount={cartCount} isDemoMode={isDemoMode} />}
      <main className="page" inert={salesClosed}>
        {isEmbedMode ? <EmbedIntroBlock /> : <IntroBlock />}

        <section className="commerce-grid" aria-label="SWRM Academic / Grad Fair booth checkout">
          <div className="catalog-column">
            <BoothPathStep
              boothPackages={boothPackages}
              boothAddonPackages={boothAddonPackages}
              selectedBoothPath={selectedBoothPath}
              selectedBoothQuantity={selectedBoothQuantity}
              canAddBoothAddOns={canAddBoothAddOns}
              cartLines={cartLines}
              onChoose={chooseBoothPath}
              onAddBoothAddon={addToCart}
            />

            {!finalBoothOnly ? <section
              id="sponsorship-menu"
              className={hasBoothPath ? "addon-menu" : "addon-menu locked"}
              aria-label="Sponsorship add-on menu"
            >
              <div className="section-heading">
                <div>
                  <p className="section-label">Step 2: build brand awareness</p>
                  <h2>Add sponsorship moments across the meeting</h2>
                </div>
                <p className="deadline-note">
                  Support ACS programming while putting your logo in the attendee path.
                </p>
              </div>

              <div className="addon-pitch">
                <strong>High-traffic options make the booth choice work harder.</strong>
                <span>
                  Coffee breaks, lanyards, speaker sessions, ads, and student awards turn
                  simple vendor registration into visible support for the chemistry community.
                </span>
              </div>

              <CategoryTabs
                activeCategory={activeCategory}
                onChange={setActiveCategory}
                categoriesToShow={menuCategories}
                disabled={!hasBoothPath}
              />

              {catalogState.message ? <p className="checkout-note">{catalogState.message}</p> : null}

              {!hasBoothPath ? (
                <div className="locked-callout">
                  Choose a booth path above to open the sponsorship menu. The recommended
                  add-ons are already visible here so vendors see the brand-building options
                  before checkout.
                </div>
              ) : null}

              <div className="package-grid">
                {visiblePackages.map((item) => (
                  <PackageCard
                    key={item.id}
                    item={item}
                    onAdd={addToCart}
                    disabled={!hasBoothPath}
                  />
                ))}
              </div>
            </section> : null}
          </div>

          <CartPanel
            vendor={vendor}
            onVendorChange={updateVendor}
            cartLines={cartLines}
            total={total}
            onQuantityChange={updateQuantity}
            onCheckout={startCheckout}
            checkoutState={checkoutState}
            emailVerification={emailVerification}
            emailVerified={emailVerified}
            onEmailVerificationCodeChange={updateEmailVerificationCode}
            onEmailVerificationConfirm={confirmEmailVerification}
            onEmailVerificationRequest={requestEmailVerification}
            hasBoothPath={hasBoothPath}
            selectedBoothPath={selectedBoothPath}
            selectedBoothItem={selectedBoothItem}
            isDemoMode={isDemoMode}
          />
        </section>

        <Deadlines />
      </main>
    </div>
  );
}

function RegistrationNoticeDialog({ onAcknowledge }) {
  const dialogRef = useRef(null);

  useEffect(() => {
    dialogRef.current?.focus();
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    return () => {
      document.body.style.overflow = originalOverflow;
    };
  }, []);

  return (
    <div className="registration-notice-overlay" role="presentation">
      <section
        className="registration-notice-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="registration-notice-title"
        ref={dialogRef}
        tabIndex={-1}
      >
        <p className="section-label">Before you continue</p>
        <h2 id="registration-notice-title">Vendor and exhibitor purchases only</h2>
        <p className="registration-notice-copy">
          This site is for purchasing vendor, recruiting, and exhibition space. It is
          {" "}<strong>not</strong>{" "}
          for conference registration, which must be done separately.
        </p>
        <button type="button" className="checkout-button compact-button" onClick={onAcknowledge}>
          OK
        </button>
      </section>
    </div>
  );
}

function SalesClosedDialog() {
  const dialogRef = useRef(null);

  useEffect(() => {
    dialogRef.current?.focus();
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    return () => {
      document.body.style.overflow = originalOverflow;
    };
  }, []);

  return (
    <div className="registration-notice-overlay" role="presentation">
      <section
        className="registration-notice-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sales-closed-title"
        ref={dialogRef}
        tabIndex={-1}
      >
        <p className="section-label">SWRM 2026</p>
        <h2 id="sales-closed-title">Sales have ended. Enjoy the Conference</h2>
        <p className="registration-notice-copy">
          Booth and sponsorship sales have closed. We look forward to
          seeing you at the Hilton Fort Worth, November 16-19.
        </p>
      </section>
    </div>
  );
}

function ConferenceHeader({ cartCount, admin = false, isDemoMode = false }) {
  const packageHref = isDemoMode ? `${appBase}?demo=1#packages` : "#packages";
  const checkoutHref = isDemoMode ? `${appBase}?demo=1#checkout` : "#checkout";

  return (
    <header>
      <div className="announcement">
        SWRM 2026 will be at Hilton Fort Worth, Nov 16-19
      </div>
      <div className="masthead">
        <nav className="masthead-inner" aria-label="Primary">
          <a href={admin ? appBase : packageHref} className="menu-link">
            {admin ? "Storefront" : "Final booth"}
          </a>
          <img
            className="conference-logo"
            src={logoUrl}
            alt="SWRM 2026 Chemistry at the Intersection of Energy, Sustainability and Biology"
          />
          <a href={admin ? `${appBase}?admin=1` : checkoutHref} className="menu-link cart-link">
            {admin ? "Admin" : `${isDemoMode ? "Demo cart" : "Cart"} (${cartCount})`}
          </a>
        </nav>
      </div>
    </header>
  );
}

function IntroBlock() {
  return (
    <section className="intro-panel">
      <div className="accent-rule" aria-hidden="true" />
      <div className="intro-copy">
        <p className="section-label">American Chemical Society Southwest Regional Meeting</p>
        <h1>Buy the final Academic / Grad Fair booth</h1>
        <p>
          Reserve the final Academic / Grad Fair booth for $500 at SWRM 2026,
          November 16-19 at the Hilton Fort Worth.
        </p>
      </div>
      <div className="intro-facts">
        <Fact value="~1,000" label="Expected attendees" />
        <Fact value="6" label="States served" />
        <Fact value="4" label="Days of programming" />
      </div>
    </section>
  );
}

function EmbedIntroBlock() {
  return (
    <section className="embed-intro-panel">
      <p className="section-label">Exposition and Grad Fair</p>
      <h1>Buy the final Academic / Grad Fair booth</h1>
      <p>
        Reserve the final Academic / Grad Fair booth for $500 at SWRM 2026,
        November 16-19 at the Hilton Fort Worth.
      </p>
    </section>
  );
}

function Fact({ value, label }) {
  return (
    <div className="fact">
      <strong>{value}</strong>
      <span>{label}</span>
    </div>
  );
}

function BoothPathStep({
  boothPackages,
  boothAddonPackages,
  selectedBoothPath,
  selectedBoothQuantity,
  canAddBoothAddOns,
  cartLines,
  onChoose,
  onAddBoothAddon
}) {
  const noBoothChoice = {
    id: noBoothChoiceId,
    name: "No booth, just logo visibility and sponsorship add-ons",
    price: 0,
    availability: "sponsorship only",
    summary:
      "Skip exhibit space and support SWRM through coffee breaks, branded items, ads, student awards, or other recognition.",
    included: [
      "Best for remote vendors, institutions, and community supporters",
      "Opens the same add-on sponsorship menu"
    ]
  };
  const commercialBoothChoice = createCommercialBoothChoice(boothPackages);
  const nonCommercialBooths = boothPackages.filter((item) => !isCommercialBooth(item));
  const choices = [commercialBoothChoice, ...nonCommercialBooths, noBoothChoice]
    .filter((item) => item && (!finalBoothOnly || item.id === finalAcademicBoothId));

  return (
    <section id="packages" className="booth-step" aria-label="Choose the final Academic / Grad Fair booth">
      <div className="section-heading">
        <div>
          <p className="section-label">Academic / Grad Fair booth</p>
          <h2>Reserve the final booth</h2>
        </div>
        <p className="deadline-note">
          One Academic / Grad Fair booth remains. Sales close Sunday, November 8, 2026 at 8:00 AM Central.
        </p>
      </div>

      <div className="booth-options-grid">
        {choices.map((item) => {
          const selectionId = item.selectionId || item.id;
          const selected = item.packageIds
            ? item.packageIds.includes(selectedBoothPath)
            : selectedBoothPath === item.id;
          const soldOut = item.id !== noBoothChoiceId && isSoldOut(item);

          return (
            <button
              key={item.id}
              type="button"
              className={[
                "booth-card",
                item.isCommercialCombined ? "commercial-booth-card" : "",
                selected ? "selected" : ""
              ].filter(Boolean).join(" ")}
              data-testid={`booth-${item.id}`}
              onClick={() => onChoose(selectionId)}
              disabled={soldOut}
              aria-pressed={selected}
            >
              <span className="card-topline">
                <span>{item.id === noBoothChoiceId ? item.availability : inventoryLabel(item)}</span>
                <span>{item.price === 0 ? "No booth" : formatCurrency(item.price)}</span>
              </span>
              <span className="booth-card-title">{item.name}</span>
              {item.label ? <span className="item-label">{item.label}</span> : null}
              <span className="summary">{item.summary}</span>
              <span className="booth-benefits">
                {item.included.slice(0, 2).map((benefit) => (
                  <span key={benefit}>{benefit}</span>
                ))}
              </span>
            </button>
          );
        })}
      </div>

      {!finalBoothOnly && boothAddonPackages.length > 0 ? (
        <div className="booth-addon-panel" aria-label="Optional booth add-ons">
          <div>
            <p className="section-label">Optional booth upgrade</p>
            <h3>Improve your booth placement</h3>
            <span>
              Add premium or corner placement after choosing a booth. Upgrade quantity cannot
              exceed your booth quantity.
            </span>
          </div>
          <div className="booth-addon-list">
            {boothAddonPackages.map((item) => {
              const soldOut = isSoldOut(item);
              const currentQuantity = cartLines.find((line) => line.id === item.id)?.quantity || 0;
              const maxQuantity = Math.min(maxQuantityFor(item), selectedBoothQuantity);
              const cannotAdd =
                !canAddBoothAddOns || soldOut || currentQuantity >= maxQuantity || maxQuantity < 1;

              return (
                <article
                  key={item.id}
                  className={cannotAdd ? "booth-addon-card disabled" : "booth-addon-card"}
                  data-testid={`booth-addon-${item.id}`}
                >
                  <div>
                    <span className="card-topline">
                      <span>{inventoryLabel(item)}</span>
                      <span>{formatCurrency(item.price)}</span>
                    </span>
                    <h4>{item.name}</h4>
                    <p>{item.summary}</p>
                    {currentQuantity > 0 ? (
                      <span className="booth-addon-status">
                        {currentQuantity} of {maxQuantity} selected
                      </span>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    className="outline-button"
                    data-testid={`add-${item.id}`}
                    onClick={() => onAddBoothAddon(item.id)}
                    disabled={cannotAdd}
                  >
                    {soldOut
                      ? "Sold out"
                      : !canAddBoothAddOns
                        ? "Pick booth first"
                        : currentQuantity >= maxQuantity
                          ? "Max added"
                          : "Add upgrade"}
                  </button>
                </article>
              );
            })}
          </div>
        </div>
      ) : null}
    </section>
  );
}

function BoothUpgradePrompt({ boothItem, addonPackages, onAdd, onDecline }) {
  const dialogRef = useRef(null);

  useEffect(() => {
    dialogRef.current?.focus();
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    function handleKeyDown(event) {
      // Escape counts as an explicit "no thanks", not a silent dismissal.
      if (event.key === "Escape") onDecline();
    }
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.body.style.overflow = originalOverflow;
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [onDecline]);

  return (
    <div className="booth-upgrade-overlay">
      <div
        className="booth-upgrade-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="booth-upgrade-title"
        ref={dialogRef}
        tabIndex={-1}
      >
        <p className="section-label">Optional booth upgrade</p>
        <h2 id="booth-upgrade-title">
          Upgrade {boothItem ? boothItem.name : "your booth"}?
        </h2>
        <p className="booth-upgrade-copy">
          Premium and corner placements are limited. Add one now, or choose "No
          thanks" to continue to the sponsorship menu without it.
        </p>
        <div className="booth-upgrade-options">
          {addonPackages.map((item) => (
            <div className="booth-upgrade-option" key={item.id}>
              <div>
                <span className="card-topline">
                  <span>{inventoryLabel(item)}</span>
                  <span>{formatCurrency(item.price)}</span>
                </span>
                <strong>{item.name}</strong>
                <p>{item.summary}</p>
              </div>
              <button
                type="button"
                className="checkout-button compact-button"
                onClick={() => onAdd(item.id)}
              >
                Add upgrade
              </button>
            </div>
          ))}
        </div>
        <button
          type="button"
          className="outline-button compact-button booth-upgrade-decline"
          onClick={onDecline}
        >
          No thanks, continue
        </button>
      </div>
    </div>
  );
}

function CategoryTabs({ activeCategory, onChange, categoriesToShow = categories, disabled = false }) {
  return (
    <div id="packages" className="category-tabs" role="tablist" aria-label="Package categories">
      {categoriesToShow.map((category) => (
        <button
          key={category.id}
          className={category.id === activeCategory ? "tab active" : "tab"}
          type="button"
          role="tab"
          aria-selected={category.id === activeCategory}
          disabled={disabled}
          onClick={() => onChange(category.id)}
        >
          {category.label}
        </button>
      ))}
    </div>
  );
}

function PackageCard({ item, onAdd, disabled = false }) {
  const soldOut = isSoldOut(item);
  const cannotAdd = disabled || soldOut;

  return (
    <article
      className={cannotAdd ? "package-card sold-out" : "package-card"}
      data-testid={`package-${item.id}`}
    >
      <div className="card-topline">
        <span>{inventoryLabel(item)}</span>
        <span>{formatCurrency(item.price)}</span>
      </div>
      <h3>{item.name}</h3>
      {item.label ? <p className="item-label">{item.label}</p> : null}
      <p className="summary">{item.summary}</p>
      <ul>
        {item.included.slice(0, 3).map((benefit) => (
          <li key={benefit}>{benefit}</li>
        ))}
      </ul>
      <button
        type="button"
        className="outline-button"
        data-testid={`add-${item.id}`}
        onClick={() => onAdd(item.id)}
        disabled={cannotAdd}
      >
        {soldOut ? "Sold out" : disabled ? "Pick booth path" : "Add"}
      </button>
    </article>
  );
}

function CartPanel({
  vendor,
  onVendorChange,
  cartLines,
  total,
  onQuantityChange,
  onCheckout,
  checkoutState,
  emailVerification,
  emailVerified,
  onEmailVerificationCodeChange,
  onEmailVerificationConfirm,
  onEmailVerificationRequest,
  hasBoothPath,
  selectedBoothPath,
  selectedBoothItem,
  isDemoMode = false
}) {
  const cartItemCount = cartLines.reduce((sum, line) => sum + line.quantity, 0);
  const canCheckout =
    hasBoothPath &&
    cartLines.length === 1 &&
    cartLines[0].id === finalAcademicBoothId &&
    cartLines[0].quantity === 1 &&
    !isSoldOut(cartLines[0].item) &&
    requiredVendorFields.every((field) => vendor[field].trim()) &&
    emailVerified;

  return (
    <aside id="checkout" className="cart-panel" aria-label="Vendor registration and cart">
      <div className="cart-panel-header">
        <p className="section-label">Checkout</p>
        <h2>Vendor registration</h2>
      </div>

      <div className="form-grid">
        <label>
          Organization <span className="required-marker" aria-hidden="true">*</span>
          <input
            value={vendor.organization}
            onChange={(event) => onVendorChange("organization", event.target.value)}
            autoComplete="organization"
            required
          />
        </label>
        <label>
          Contact name <span className="required-marker" aria-hidden="true">*</span>
          <input
            value={vendor.contactName}
            onChange={(event) => onVendorChange("contactName", event.target.value)}
            autoComplete="name"
            required
          />
        </label>
        <label>
          Email <span className="required-marker" aria-hidden="true">*</span>
          <input
            value={vendor.email}
            onChange={(event) => onVendorChange("email", event.target.value)}
            autoComplete="email"
            type="email"
            required
          />
        </label>
        <label>
          Phone <span className="required-marker" aria-hidden="true">*</span>
          <input
            value={vendor.phone}
            onChange={(event) => onVendorChange("phone", event.target.value)}
            autoComplete="tel"
            type="tel"
            required
          />
        </label>
        <EmailVerificationPanel
          email={vendor.email}
          emailVerification={emailVerification}
          emailVerified={emailVerified}
          onCodeChange={onEmailVerificationCodeChange}
          onConfirm={onEmailVerificationConfirm}
          onRequest={onEmailVerificationRequest}
        />
        <label className="span-all">
          Website (optional)
          <input
            value={vendor.website}
            onChange={(event) => onVendorChange("website", event.target.value)}
            autoComplete="url"
            inputMode="url"
            placeholder="https://"
          />
        </label>
        <label className="span-all">
          Logo / follow-up notes
          <textarea
            value={vendor.notes}
            onChange={(event) => onVendorChange("notes", event.target.value)}
            placeholder="Optional: PO notes, ad file timing, or sponsorship details"
            maxLength={500}
          />
        </label>
        <p className="checkout-note span-all">
          Please email your logo (vector SVG/EPS/PDF preferred, or a high-resolution PNG) to Jonathan
          Dannatt at{" "}
          <a href="mailto:jdannatt@udallas.edu?subject=SWRM%202026%20sponsor%20logo">
            jdannatt@udallas.edu
          </a>
          .
        </p>
      </div>

      <div className="booth-summary">
        <span>Booth</span>
        <strong>
          {selectedBoothItem?.name || "Select the Academic / Grad Fair booth"}
        </strong>
      </div>

      <div className="cart-block">
        <div className="cart-heading">
          <h3>Cart</h3>
          <span>
            {cartItemCount} {cartItemCount === 1 ? "item" : "items"}
          </span>
        </div>

        {cartLines.length === 0 ? (
          <p className="empty-cart">Your Academic / Grad Fair booth will appear here.</p>
        ) : (
          <div className="cart-lines">
            {cartLines.map((line) => (
              <div className="cart-line" key={line.id} data-testid={`cart-line-${line.id}`}>
                <div>
                  <strong>{line.item.name}</strong>
                  <span>{formatCurrency(line.item.price)} each</span>
                </div>
                <div className="quantity-control" aria-label={`${line.item.name} quantity`}>
                  <button
                    type="button"
                    data-testid={`decrease-${line.id}`}
                    onClick={() => onQuantityChange(line.id, -1)}
                  >
                    -
                  </button>
                  <span>{line.quantity}</span>
                  <button
                    type="button"
                    data-testid={`increase-${line.id}`}
                    disabled={line.quantity >= 1 || isSoldOut(line.item)}
                    onClick={() => onQuantityChange(line.id, 1)}
                  >
                    +
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="total-row">
          <span>Total</span>
          <strong>{formatCurrency(total)}</strong>
        </div>
      </div>

      <button
        type="button"
        className="checkout-button"
        onClick={onCheckout}
        disabled={!canCheckout || checkoutState.status === "loading"}
      >
        {checkoutState.status === "loading"
          ? isDemoMode
            ? "Opening test checkout..."
            : "Creating checkout..."
          : isDemoMode
            ? "Run demo checkout"
            : "Proceed to checkout"}
      </button>

      {checkoutState.status === "manual" && checkoutState.url ? (
        <a
          className="checkout-button manual-checkout-link"
          href={checkoutState.url}
          target="_blank"
          rel="noopener noreferrer"
        >
          Open secure checkout
        </a>
      ) : null}

      {checkoutState.message ? (
        <p className={checkoutState.status === "error" ? "checkout-error" : "checkout-note"}>
          {checkoutState.message}
        </p>
      ) : !hasBoothPath ? (
        <p className="checkout-note">Select the Academic / Grad Fair booth before checkout opens.</p>
      ) : !emailVerified ? (
        <p className="checkout-note">Verify the vendor email address before checkout opens.</p>
      ) : isDemoMode ? (
        <p className="checkout-note">
          Demo checkout opens Stripe test mode, captures vendor registration, and adjusts only
          this browser's temporary inventory after the test payment succeeds.
        </p>
      ) : null}
    </aside>
  );
}

function EmailVerificationPanel({
  email,
  emailVerification,
  emailVerified,
  onCodeChange,
  onConfirm,
  onRequest
}) {
  const normalizedEmail = normalizeEmailValue(email);
  const codeSentForThisEmail =
    Boolean(emailVerification.verificationId) && emailVerification.email === normalizedEmail;
  const busy = emailVerification.status === "sending" || emailVerification.status === "checking";
  const canSend = Boolean(normalizedEmail) && !busy;
  const canConfirm = codeSentForThisEmail && emailVerification.code.length === 6 && !busy;
  const requestButtonLabel =
    emailVerification.status === "sending"
      ? "Sending..."
      : codeSentForThisEmail
        ? "Resend code"
        : "Send code";

  return (
    <div className={`email-verification span-all ${emailVerified ? "verified" : ""}`}>
      <div className="email-verification-header">
        <span>Email verification</span>
        {emailVerified ? <strong>Verified</strong> : <strong>Required</strong>}
      </div>
      <div className="email-verification-actions">
        <button
          type="button"
          className={
            codeSentForThisEmail
              ? "email-resend-button"
              : "outline-button compact-button"
          }
          onClick={onRequest}
          disabled={!canSend}
        >
          {requestButtonLabel}
        </button>
        <label>
          Code
          <input
            value={emailVerification.code}
            onChange={(event) => onCodeChange(event.target.value)}
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="000000"
            disabled={!codeSentForThisEmail || emailVerified}
          />
        </label>
        <button
          type="button"
          className="outline-button compact-button"
          onClick={onConfirm}
          disabled={!canConfirm || emailVerified}
        >
          {emailVerification.status === "checking" ? "Checking..." : "Verify"}
        </button>
      </div>
      {emailVerification.message ? (
        <p className={emailVerification.status === "error" ? "checkout-error" : "checkout-note"}>
          {emailVerification.message}
        </p>
      ) : null}
    </div>
  );
}

function Deadlines() {
  const rows = [
    ["October 5, 2026", "Early-bird deadline for commercial and non-profit booths"],
    ["October 15, 2026", "Early-bird deadline for Academic / Grad Fair booths"],
    ["October 31, 2026", "Original booth sales close; program book ad copy due"],
    ["November 1, 2026", "Slide reel, signage, and program book sent to printer"],
    ["November 8, 2026", "Final Academic / Grad Fair booth sales close (8:00 AM Central)"],
    ["November 16-19, 2026", "SWRM 2026 show dates"],
    ["November 16-18, 2026", "Graduate Recruitment Fair (Monday through Wednesday)"]
  ];

  return (
    <section className="deadlines">
      <div className="section-heading">
        <div>
          <p className="section-label">Logistics & next steps</p>
          <h2>Exhibit floor and deadlines</h2>
        </div>
      </div>
      <div className="deadline-table">
        {rows.map(([date, milestone]) => (
          <div className="deadline-row" key={date}>
            <strong>{date}</strong>
            <span>{milestone}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

function SalesClosed({ isEmbedMode = false }) {
  return (
    <div className={"app-shell result-shell " + (isEmbedMode ? "embed-shell" : "")}>
      {isEmbedMode ? null : (
        <header>
          <div className="masthead">
            <div className="masthead-inner closed-masthead">
              <img
                className="conference-logo"
                src={logoUrl}
                alt="SWRM 2026 Chemistry at the Intersection of Energy, Sustainability and Biology"
              />
            </div>
          </div>
        </header>
      )}
      <main className="page">
        <section className="intro-panel result-panel">
          <div className="accent-rule" aria-hidden="true" />
          <div className="intro-copy">
            <p className="section-label">American Chemical Society Southwest Regional Meeting</p>
            <h1>SWRM 2026 sponsorship sales are closed.</h1>
            <p>Thank you to every sponsor and exhibitor who supported the meeting.</p>
          </div>
        </section>
      </main>
    </div>
  );
}

function CheckoutResult({ status, isDemoMode = false, isEmbedMode = false }) {
  const params = new URLSearchParams(window.location.search);
  const isMock = params.get("mock") === "1";
  const isDemoCheckout = isDemoMode || isMock;
  const isSuccess = status === "success";
  const stripeSessionId = params.get("session_id") || "";
  const [demoOrder, setDemoOrder] = useState(() =>
    isDemoCheckout ? readStoredDemoOrder() || readPendingDemoOrder() : null
  );
  const [purchaseRecordState, setPurchaseRecordState] = useState({
    status: isSuccess && !isDemoCheckout ? "loading" : "idle",
    message: ""
  });

  useEffect(() => {
    if (!isDemoCheckout) return;
    if (!isSuccess) {
      clearPendingDemoOrder();
      return;
    }
    const finalizedOrder = finalizeDemoCheckout();
    if (finalizedOrder) setDemoOrder(finalizedOrder);
  }, [isSuccess, isDemoCheckout]);

  useEffect(() => {
    if (!isSuccess || isDemoCheckout) return;

    if (!stripeSessionId) {
      setPurchaseRecordState({
        status: "error",
        message: "Stripe did not return a session id on this success page."
      });
      return;
    }

    let canceled = false;

    async function confirmPurchaseRecord() {
      try {
        const response = await fetch(confirmCheckoutEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId: stripeSessionId })
        });
        const data = await readJson(response);
        if (canceled) return;

        setPurchaseRecordState({
          status: data.recorded ? "success" : "pending",
          message: data.recorded
            ? `SWRM order book marked paid from Stripe session ${data.sessionId}.`
            : data.paid
              ? `Stripe says this payment is ${data.paymentStatus || "paid"}, but it was not matched to an SWRM order record.`
              : `Stripe session ${data.sessionId} is ${data.paymentStatus || data.status || "pending"}; the order book will update when payment completes.`
        });
      } catch (error) {
        if (canceled) return;
        setPurchaseRecordState({
          status: "error",
          message: error.message || "Stripe confirmation could not update the SWRM order book."
        });
      }
    }

    confirmPurchaseRecord();
    return () => {
      canceled = true;
    };
  }, [isSuccess, isDemoCheckout, stripeSessionId]);

  return (
    <div className={"app-shell result-shell " + (isEmbedMode ? "embed-shell" : "")}>
      {isEmbedMode ? null : <ConferenceHeader cartCount={0} isDemoMode={isDemoCheckout} />}
      <main className="page">
        <section className="intro-panel result-panel">
          <div className="accent-rule" aria-hidden="true" />
          <div className="intro-copy">
            <p className="section-label">
              {isSuccess
                ? isDemoCheckout
                  ? "Demo checkout complete"
                  : "Checkout complete"
                : "Checkout canceled"}
            </p>
            <h1>
              {isSuccess
                ? isDemoCheckout
                  ? "Demo checkout ran like the real flow."
                  : "Thank you for supporting SWRM 2026."
                : "Your cart is still open."}
            </h1>
            {isSuccess && !isDemoCheckout ? (
              <>
                <p>Stripe has confirmed the checkout session. The SWRM team can follow up with logo, ad, and booth details.</p>
                <p className="checkout-note">
                  Please email your logo (vector SVG/EPS/PDF preferred, or a high-resolution PNG) to Jonathan
                  Dannatt at{" "}
                  <a href="mailto:jdannatt@udallas.edu?subject=SWRM%202026%20sponsor%20logo">
                    jdannatt@udallas.edu
                  </a>
                  .
                </p>
              </>
            ) : (
              <p>
                {isSuccess
                  ? "Stripe test checkout completed. Real SWRM inventory was not changed; this browser's demo inventory and vendor registration sandbox were updated so you can verify the full purchase path."
                  : "No payment was completed. Return to the portal when you are ready to continue."}
              </p>
            )}
            {isSuccess && isDemoCheckout && demoOrder ? (
              <div className="demo-confirmation-grid">
                <div className="demo-receipt" aria-label="Demo order summary">
                  <span>Demo order {demoOrder.id}</span>
                  <strong>{formatCurrency(demoOrder.total)}</strong>
                  <span>{demoOrder.itemCount} sponsorship item(s) simulated</span>
                  <span>
                    {demoOrder.completedAt ? "Demo order book updated" : "Finalizing demo order book"}
                  </span>
                </div>
                <div className="demo-registration" aria-label="Demo vendor registration summary">
                  <span>Vendor registration captured</span>
                  <strong>{demoOrder.vendor.organization}</strong>
                  <dl>
                    <div>
                      <dt>Contact</dt>
                      <dd>{demoOrder.vendor.contactName}</dd>
                    </div>
                    <div>
                      <dt>Email</dt>
                      <dd>{demoOrder.vendor.email}</dd>
                    </div>
                    <div>
                      <dt>Email status</dt>
                      <dd>
                        {demoOrder.emailVerification?.status === "verified"
                          ? "Verified"
                          : "Not verified"}
                      </dd>
                    </div>
                    <div>
                      <dt>Phone</dt>
                      <dd>{demoOrder.vendor.phone || "Not provided"}</dd>
                    </div>
                    <div>
                      <dt>Website</dt>
                      <dd>{demoOrder.vendor.website || "Not provided"}</dd>
                    </div>
                  </dl>
                </div>
              </div>
            ) : null}
            {isSuccess && !isDemoCheckout ? (
              <p
                className={
                  purchaseRecordState.status === "error" ? "checkout-error" : "checkout-note"
                }
              >
                {purchaseRecordState.message || "Confirming Stripe purchase record..."}
              </p>
            ) : null}
            <div className="result-actions">
              {isEmbedMode ? (
                <a className="outline-button result-link" href={embedHostPageUrl}>
                  Back to the SWRM 2026 exposition page
                </a>
              ) : (
                <a className="outline-button result-link" href={storefrontHref({ demo: isDemoCheckout, embed: isEmbedMode })}>
                  {isDemoCheckout ? "Back to demo portal" : "Back to portal"}
                </a>
              )}
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}

function createInitialCatalog() {
  return fallbackPackages.map((item, index) => normalizePackage(withInventoryDefaults(item, index)));
}

function normalizePackage(item) {
  return {
    ...item,
    price: Number(item.price || 0),
    priceCents: Number(item.priceCents || 0),
    included: Array.isArray(item.included) ? item.included : [],
    stockTotal: item.stockTotal === undefined ? null : item.stockTotal,
    stockRemaining: item.stockRemaining === undefined ? null : item.stockRemaining,
    active: item.active !== false
  };
}

function applyDemoInventory(catalog, inventory) {
  if (!inventory?.items) return catalog;
  return catalog.map((item) => {
    const demoItem = inventory.items[item.id];
    if (!demoItem) return item;
    return {
      ...item,
      stockTotal: demoItem.stockTotal,
      stockRemaining: demoItem.stockRemaining
    };
  });
}

function ensureStoredDemoInventory(catalog) {
  const nextInventory = ensureDemoInventory(catalog, readStoredDemoInventory());
  writeStoredDemoInventory(nextInventory);
  return nextInventory;
}

function ensureDemoInventory(catalog, currentInventory) {
  const safeInventory = currentInventory?.items ? currentInventory : createDemoInventory([]);
  const items = { ...safeInventory.items };

  catalog.forEach((item) => {
    if (!items[item.id]) {
      items[item.id] = inventoryRecordFromItem(item);
    }
  });

  return {
    version: 1,
    seededAt: safeInventory.seededAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    items
  };
}

function createDemoInventory(catalog) {
  return {
    version: 1,
    seededAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    items: Object.fromEntries(catalog.map((item) => [item.id, inventoryRecordFromItem(item)]))
  };
}

function inventoryRecordFromItem(item) {
  return {
    stockTotal: Number.isInteger(item.stockTotal) ? item.stockTotal : null,
    stockRemaining: Number.isInteger(item.stockRemaining) ? item.stockRemaining : null
  };
}

function reserveDemoInventory(inventory, cartLines) {
  const items = { ...inventory.items };

  cartLines.forEach((line) => {
    const current = items[line.id] || inventoryRecordFromItem(line.item);
    if (!Number.isInteger(current.stockRemaining)) {
      items[line.id] = current;
      return;
    }

    if (current.stockRemaining < line.quantity) {
      throw new Error(`${line.item.name} no longer has enough demo inventory.`);
    }

    items[line.id] = {
      ...current,
      stockRemaining: current.stockRemaining - line.quantity
    };
  });

  return {
    ...inventory,
    updatedAt: new Date().toISOString(),
    items
  };
}

function generateDemoOrderId() {
  // Random, not time-based: two demo checkouts in the same millisecond would otherwise
  // collide on the server's primary key, and a predictable id could be pre-claimed to make
  // another visitor's demo checkout fail.
  const token =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `demo_${token}`;
}

function createDemoOrder({ cartLines, total, vendor, emailVerification }) {
  return {
    id: generateDemoOrderId(),
    createdAt: new Date().toISOString(),
    vendor: {
      organization: cleanDemoValue(vendor.organization),
      contactName: cleanDemoValue(vendor.contactName),
      email: cleanDemoValue(vendor.email),
      phone: cleanDemoValue(vendor.phone),
      website: cleanDemoValue(vendor.website),
      notes: cleanDemoValue(vendor.notes)
    },
    emailVerification: emailVerification?.token
      ? {
          status: "verified",
          email: emailVerification.email,
          verificationId: emailVerification.verificationId,
          verifiedAt: new Date().toISOString()
        }
      : { status: "unverified" },
    itemCount: cartLines.reduce((sum, line) => sum + line.quantity, 0),
    total,
    items: cartLines.map((line) => ({
      id: line.id,
      name: line.item.name,
      quantity: line.quantity,
      price: line.item.price
    }))
  };
}

function cleanDemoValue(value) {
  return String(value || "").trim();
}

function normalizeEmailValue(value) {
  return String(value || "").trim().toLowerCase();
}

function isEmailVerifiedForVendor(email, emailVerification) {
  return Boolean(
    emailVerification?.token &&
      emailVerification.status === "verified" &&
      emailVerification.email === normalizeEmailValue(email)
  );
}

function checkoutEmailVerificationPayload(emailVerification) {
  return {
    verificationId: emailVerification.verificationId,
    token: emailVerification.token
  };
}

function readRegistrationNoticeAcknowledged() {
  try {
    return window.localStorage.getItem(registrationNoticeStorageKey) === "1";
  } catch (error) {
    return false;
  }
}

function writeRegistrationNoticeAcknowledged() {
  try {
    window.localStorage.setItem(registrationNoticeStorageKey, "1");
  } catch (error) {
    // The notice still dismisses for this session if persistent storage is blocked.
  }
}

function readStoredDemoInventory() {
  try {
    const rawValue = window.localStorage.getItem(demoInventoryStorageKey);
    return rawValue ? JSON.parse(rawValue) : null;
  } catch (error) {
    return null;
  }
}

function writeStoredDemoInventory(inventory) {
  try {
    window.localStorage.setItem(demoInventoryStorageKey, JSON.stringify(inventory));
  } catch (error) {
    // Demo mode can still run with in-memory inventory if storage is unavailable.
  }
}

function writeStoredDemoOrder(order) {
  try {
    window.sessionStorage.setItem(demoOrderStorageKey, JSON.stringify(order));
  } catch (error) {
    // Receipt details are nice-to-have; checkout state remains visible without them.
  }
  appendStoredDemoOrder(order);
}

function writePendingDemoOrder(order) {
  try {
    window.sessionStorage.setItem(pendingDemoOrderStorageKey, JSON.stringify(order));
  } catch (error) {
    // Pending order data is recovered from the cart before redirect when storage is available.
  }
}

function readStoredDemoOrder() {
  try {
    const rawValue = window.sessionStorage.getItem(demoOrderStorageKey);
    return rawValue ? JSON.parse(rawValue) : null;
  } catch (error) {
    return null;
  }
}

function readPendingDemoOrder() {
  try {
    const rawValue = window.sessionStorage.getItem(pendingDemoOrderStorageKey);
    return rawValue ? JSON.parse(rawValue) : null;
  } catch (error) {
    return null;
  }
}

function clearPendingDemoOrder() {
  try {
    window.sessionStorage.removeItem(pendingDemoOrderStorageKey);
  } catch (error) {
    // Ignore storage failures during demo cleanup.
  }
}

function clearStoredDemoOrder() {
  try {
    window.sessionStorage.removeItem(demoOrderStorageKey);
  } catch (error) {
    // Ignore storage failures during demo cleanup.
  }
  clearPendingDemoOrder();
  try {
    window.localStorage.removeItem(demoOrdersStorageKey);
  } catch (error) {
    // Ignore storage failures during demo cleanup.
  }
  try {
    window.localStorage.removeItem(completedDemoOrderIdsStorageKey);
  } catch (error) {
    // Ignore storage failures during demo cleanup.
  }
}

function appendStoredDemoOrder(order) {
  try {
    const rawValue = window.localStorage.getItem(demoOrdersStorageKey);
    const current = rawValue ? JSON.parse(rawValue) : [];
    const orders = Array.isArray(current) ? current : [];
    const nextOrders = [order, ...orders.filter((item) => item?.id !== order.id)].slice(0, 50);
    window.localStorage.setItem(demoOrdersStorageKey, JSON.stringify(nextOrders));
  } catch (error) {
    // Demo order history is only for local verification.
  }
}

function finalizeDemoCheckout() {
  const params = new URLSearchParams(window.location.search);
  const orderId = params.get("demo_order") || "";
  const stripeSessionId = params.get("session_id") || "";
  const pendingOrder = readPendingDemoOrder();
  const storedOrder = readStoredDemoOrder();
  const order =
    pendingOrder && (!orderId || pendingOrder.id === orderId)
      ? pendingOrder
      : storedOrder && (!orderId || storedOrder.id === orderId)
        ? storedOrder
        : null;

  if (!order?.id) return null;
  if (isCompletedDemoOrder(order.id)) return storedOrder || order;

  const completedOrder = {
    ...order,
    status: "demo",
    stripeDemo: true,
    stripeSessionId,
    paymentStatus: stripeSessionId ? "paid" : "simulated",
    completedAt: new Date().toISOString()
  };

  try {
    const currentInventory = ensureDemoInventory(createInitialCatalog(), readStoredDemoInventory());
    const nextInventory = reserveDemoInventory(currentInventory, demoOrderToCartLines(order));
    writeStoredDemoInventory(nextInventory);
  } catch (error) {
    // The demo receipt/order book should still prove vendor capture if local inventory storage fails.
  }

  markCompletedDemoOrder(order.id);
  writeStoredDemoOrder(completedOrder);
  clearPendingDemoOrder();
  return completedOrder;
}

function demoOrderToCartLines(order) {
  return (Array.isArray(order.items) ? order.items : []).map((item) => ({
    id: item.id,
    quantity: Math.max(1, Number(item.quantity) || 1),
    item: {
      id: item.id,
      name: item.name || "Demo sponsorship item",
      stockTotal: null,
      stockRemaining: null
    }
  }));
}

function isCompletedDemoOrder(orderId) {
  return readCompletedDemoOrderIds().has(orderId);
}

function markCompletedDemoOrder(orderId) {
  const ids = readCompletedDemoOrderIds();
  ids.add(orderId);
  try {
    window.localStorage.setItem(completedDemoOrderIdsStorageKey, JSON.stringify(Array.from(ids).slice(-100)));
  } catch (error) {
    // Demo completion tracking is only used to prevent duplicate local inventory updates.
  }
}

function readCompletedDemoOrderIds() {
  try {
    const rawValue = window.localStorage.getItem(completedDemoOrderIdsStorageKey);
    const parsed = rawValue ? JSON.parse(rawValue) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter(Boolean) : []);
  } catch (error) {
    return new Set();
  }
}

function clearDemoSandbox() {
  try {
    window.localStorage.removeItem(demoInventoryStorageKey);
  } catch (error) {
    // Ignore storage failures during demo cleanup.
  }
  clearStoredDemoOrder();
}

function maxQuantityFor(item) {
  const max = Number.isInteger(item.stockRemaining) ? Math.max(0, item.stockRemaining) : 99;
  return finalBoothOnly && item.id === finalAcademicBoothId ? Math.min(1, max) : max;
}

function maxQuantityForCartItem(item, lines, boothPath) {
  const inventoryMax = maxQuantityFor(item);
  if (!isBoothAddon(item)) return inventoryMax;
  return Math.min(inventoryMax, physicalBoothQuantity(lines, boothPath));
}

function clampBoothAddOns(lines, catalogById, boothPath) {
  return lines
    .map((line) => {
      const item = catalogById.get(line.id);
      if (!item || !isBoothAddon(item)) return line;
      const maxQuantity = maxQuantityForCartItem(item, lines, boothPath);
      if (maxQuantity < 1) return null;
      return { ...line, quantity: Math.min(line.quantity, maxQuantity) };
    })
    .filter(Boolean);
}

function physicalBoothQuantity(lines, boothPath) {
  if (!boothPath || boothPath === noBoothChoiceId) return 0;
  const line = lines.find((item) => item.id === boothPath);
  return Math.max(0, Number(line?.quantity) || 0);
}

function packageId(itemOrId) {
  return typeof itemOrId === "string" ? itemOrId : itemOrId?.id || "";
}

function isCommercialBooth(itemOrId) {
  return commercialBoothIds.has(packageId(itemOrId));
}

function isBoothAddon(itemOrId) {
  return boothAddonIds.has(packageId(itemOrId));
}

function isPhysicalBooth(itemOrId) {
  const item = typeof itemOrId === "string" ? null : itemOrId;
  return (item?.category === "booths" || packageId(itemOrId).startsWith("booth-")) && !isBoothAddon(itemOrId);
}

function isSoldOut(item) {
  return item.active === false || item.stockRemaining === 0;
}

function createCommercialBoothChoice(boothPackages) {
  const early = boothPackages.find((item) => item.id === commercialBoothEarlyId);
  const regular = boothPackages.find((item) => item.id === commercialBoothRegularId);
  if (!early && !regular) return null;

  const earlyIsCurrent = Boolean(early && !isSoldOut(early) && Date.now() < commercialEarlyBirdEndsAt);
  const regularIsAvailable = Boolean(regular && !isSoldOut(regular));
  const selection = earlyIsCurrent ? early : regularIsAvailable ? regular : early || regular;
  const fallback = early || regular;
  const earlyPrice = early ? formatCurrency(early.price) : null;
  const regularPrice = regular ? formatCurrency(regular.price) : null;
  let priceNote = selection.label;
  if (earlyIsCurrent && early?.label) {
    priceNote = early.label;
  }
  if (earlyPrice && regularPrice && earlyPrice !== regularPrice) {
    priceNote = `Early bird ${earlyPrice} through Oct 5; ${regularPrice} after Oct 5`;
  }

  return {
    ...fallback,
    id: commercialBoothChoiceId,
    packageIds: [commercialBoothEarlyId, commercialBoothRegularId],
    selectionId: selection.id,
    price: selection.price,
    priceCents: selection.priceCents,
    stockRemaining: selection.stockRemaining,
    active: selection.active,
    availability: selection.availability,
    label: priceNote,
    summary: "Commercial exhibit booth with table, chairs, power, badges, and standard exhibit support.",
    included: ["Standard vendor or exhibitor presence"],
    isCommercialCombined: true
  };
}

function inventoryLabel(item) {
  if (item.active === false) return "Hidden";
  if (item.stockRemaining === 0) return "Sold out";
  if (Number.isInteger(item.stockRemaining)) return `${item.stockRemaining} left`;
  return item.availability;
}
