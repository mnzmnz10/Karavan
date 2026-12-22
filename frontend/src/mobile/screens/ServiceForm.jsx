import { useRates } from "../useRates";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "../toast";
import { Camera, Plus, Trash2, Loader2, X, Eye, EyeOff, Search, ChevronLeft, ChevronRight, Gift, CornerDownRight, GripVertical, Tags } from "lucide-react";
import { DndContext, closestCenter, MouseSensor, TouchSensor, useSensor, useSensors } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useCatalog, catRate } from "../catalog";
import { services as servicesApi } from "../api";
import { cache } from "../cache";
import { Sheet, money, todayISO } from "../ui";
import { keepCaret } from "../../lib/caret";
import BulletTextarea from "../../components/BulletTextarea";
import ProductPickerSheet from "../ProductPickerSheet";
import { insertSubItem, removeItemWithSubs, cleanServiceItems, moveServiceItem, itemKey, newHeaderItem, categorySubtotal, CATEGORY_SUGGESTIONS, serviceItemQty, serviceKdvRate, serviceKdvAmount, DEFAULT_KDV_RATE, serviceCostRate, productCostFields } from "../../lib/serviceItems";

const DRAFT_KEY = "service_draft";

const STATUSES = [
  { key: "received", label: "Geldi" },
  { key: "in_progress", label: "İşlemde" },
  { key: "delivered", label: "Teslim" },
];
const today = () => todayISO();

// Görsel sıkıştırma (base64 şişmesin): max kenar 1280, JPEG 0.7
export function compressImage(file, max = 1280, quality = 0.72) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const w = Math.round(img.width * scale), h = Math.round(img.height * scale);
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      c.getContext("2d").drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL("image/jpeg", quality));
    };
    img.onerror = (e) => { URL.revokeObjectURL(url); reject(e); };
    img.src = url;
  });
}

// Sürüklenebilir kalem satırı: dinleyiciler yalnız tutamağa bağlanır (iOS WKWebView'de HTML5 DnD yok → dnd-kit TouchSensor)
function SortableItem({ id, className, children }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  const style = { transform: CSS.Transform.toString(transform), transition, position: "relative", zIndex: isDragging ? 30 : undefined, boxShadow: isDragging ? "0 8px 24px rgba(0,0,0,0.18)" : undefined, opacity: isDragging ? 0.85 : 1 };
  return <div ref={setNodeRef} style={style} {...attributes} className={className}>{children(listeners)}</div>;
}

function Group({ title, children }) {
  return (
    <div className="mt-4">
      {title && <div className="mb-1.5 px-1 text-[12px] font-bold uppercase tracking-wide text-slate-400">{title}</div>}
      <div className="overflow-hidden rounded-2xl bg-white">{children}</div>
    </div>
  );
}
function Field({ label, children, last }) {
  return (
    <div className={`flex items-center gap-3 px-4 py-2.5 ${last ? "" : "border-b border-slate-100"}`}>
      <span className="w-24 shrink-0 text-[14px] font-medium" style={{ color: "var(--m-ink-2)" }}>{label}</span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
// TR cep/sabit: 10-11 hane → "0555 111 22 33"; +90/90 önekini sadeleştirir; tanınmazsa dokunmaz
export function formatPhoneTR(v) {
  let d = String(v || "").replace(/\D/g, "");
  if (d.startsWith("90") && d.length === 12) d = d.slice(2);
  if (d.length === 10 && !d.startsWith("0")) d = "0" + d;
  if (d.length !== 11 || !d.startsWith("0")) return v;
  return `${d.slice(0, 4)} ${d.slice(4, 7)} ${d.slice(7, 9)} ${d.slice(9, 11)}`;
}
// TR plaka: "59abc123" / "59 ab 1234" → "59 ABC 123"; kalıba uymazsa sadece büyük harf
export function formatPlateTR(v) {
  const raw = String(v || "").toLocaleUpperCase("tr").replace(/\s+/g, "");
  const m = /^(\d{2})([A-ZÇĞİÖŞÜ]{1,3})(\d{2,5})$/.exec(raw);
  return m ? `${m[1]} ${m[2]} ${m[3]}` : String(v || "").toLocaleUpperCase("tr");
}
const inp = "w-full bg-transparent text-[15px] text-right placeholder:text-slate-300";

// İşçilik kalemi: geliş girilmemişse maliyet 0 (tamamı kâr). Eski tekliften aktarımlarda unit_cost boş kalmıştı.
export const isLaborItem = (it) => /işçilik|iscilik|işcilik/.test(String(it?.name || "").toLocaleLowerCase("tr"));

export default function ServiceForm({ open, initial, onClose, onSaved, prodCost }) {
  const editing = !!initial?.id;
  const defaults = () => ({
    customer_name: initial?.customer_name || "",
    phone: initial?.phone || "",
    vehicle_brand: initial?.vehicle_brand || "",
    vehicle_model: initial?.vehicle_model || "",
    plate: initial?.plate || "",
    is_trailer: !!initial?.is_trailer,
    arrival_date: initial?.arrival_date || today(),
    delivery_date: initial?.delivery_date || "",
    status: initial?.status || "received",
    operations: initial?.operations || "",
    items: (initial?.items || []).map((it) => ({ ...it })),
    photos: [...(initial?.photos || [])],
    notes: initial?.notes || "",
    discount_amount: Number(initial?.discount_amount) > 0 ? String(initial.discount_amount) : "",
    kdv_enabled: !!initial?.kdv_enabled,
    kdv_rate: initial?.kdv_rate != null ? String(initial.kdv_rate) : String(DEFAULT_KDV_RATE),
    warranty_months: initial?.warranty_months != null ? String(initial.warranty_months) : "",
    warranty_note: initial?.warranty_note || "",
    payment_account: initial?.payment_account || "",
  });
  const [showProfit, setShowProfit] = useState(() => cache.get("svc_profit") === true);
  useEffect(() => { cache.set("svc_profit", showProfit); }, [showProfit]);
  const [f, setF] = useState(() => {
    // Yeni kayıt için taslak varsa geri yükle (foto hariç — kota). Tekliften aktarımda taslak YOK.
    if (!editing && !initial?.fromQuote) {
      const d = cache.get(DRAFT_KEY);
      if (d && typeof d === "object") return { ...defaults(), ...d, photos: [] };
    }
    return defaults();
  });
  const [busy, setBusy] = useState(false);
  const [imgBusy, setImgBusy] = useState(false);
  // Düzenlemede kaydedilmemiş değişiklik varsa kapatmadan önce sor (yeni kayıtta taslak zaten saklanıyor)
  const snap = (x) => JSON.stringify(x, (k, v) => (k === "_uid" ? undefined : v)); // sürükle kimliği değişiklik sayılmaz
  const [initialSnap] = useState(() => snap(f));
  const guardedClose = () => {
    if (editing && !busy && snap(f) !== initialSnap && !window.confirm("Kaydedilmemiş değişiklikler silinsin mi?")) return;
    onClose();
  };
  const fileRef = useRef();
  const set = (k, v) => setF((p) => ({ ...p, [k]: v }));

  // Yeni kayıt taslağını kalıcı yap (foto hariç). Düzenlemede taslak tutulmaz.
  useEffect(() => {
    if (!editing && open && !initial?.fromQuote) {
      const { photos, ...rest } = f;
      cache.set(DRAFT_KEY, rest);
    }
  }, [f, editing, open]);

  const clearDraft = () => { cache.set(DRAFT_KEY, null); setF(defaults()); toast.success("Taslak temizlendi"); };

  const total = useMemo(
    () => f.items.reduce((a, it) => {
      if (it.header || it.gift) return a; // hediye toplama girmez
      const q = serviceItemQty(it.qty);
      const up = parseFloat(it.unit_price) || 0;
      const rate = it.currency && it.currency !== "TRY" ? (parseFloat(it.rate) || 1) : 1;
      return a + up * q * rate;
    }, 0),
    [f.items]
  );

  // Katalogdan kalem: satış = liste (TL), geliş = indirimli (yoksa liste) — masaüstü addServiceItemFromProduct ile aynı
  const catalog = useCatalog(open);
  const [catQ, setCatQ] = useState("");
  const catResults = useMemo(() => {
    const s = catQ.trim().toLocaleLowerCase("tr");
    if (s.length < 2) return [];
    return catalog.filter((p) => (p.name || "").toLocaleLowerCase("tr").includes(s)).slice(0, 12);
  }, [catQ, catalog]);
  const [pickOpen, setPickOpen] = useState(false);
  // Maliyet ürünün kendi para biriminde (indirimli fiyat), kuru ürünün TL karşılığından
  const catItem = (p, qty) => ({ name: p.name, qty, unit_price: Math.round(p.list_price_try), ...productCostFields(p, { [p.currency]: catRate(p) }), currency: "TRY" });
  const addPicked = (picked) => {
    const add = picked.map(({ product: p, qty }) => catItem(p, qty));
    set("items", [...f.items, ...add]);
    toast.success(`${add.length} kalem eklendi`);
  };
  const addFromCatalog = (p) => {
    set("items", [...f.items, catItem(p, 1)]);
    setCatQ("");
    toast.success(`${p.name} eklendi`);
  };
  // Kalem adı önerileri: eski servis kalemleri (işçilik vb.) + katalog ürün adları
  const itemNames = useMemo(() => {
    const seen = new Map();
    const add = (n) => { const v = String(n || "").trim(); if (v && !seen.has(v.toLocaleLowerCase("tr"))) seen.set(v.toLocaleLowerCase("tr"), v); };
    (cache.get("services") || cache.get("dashboard")?.services || []).forEach((x) => (x.items || []).forEach((it) => add(it.name)));
    catalog.forEach((p) => add(p.name));
    return Array.from(seen.values()).slice(0, 600);
  }, [catalog]);
  const [focusItem, setFocusItem] = useState(null); // yeni elle kalemde ad alanına odaklan
  const addItem = () => { setFocusItem(f.items.length); set("items", [...f.items, { name: "", qty: 1, unit_price: "", unit_cost: "", currency: "TRY" }]); };
  const [notesOpen, setNotesOpen] = useState(false);
  const movePhoto = (i, d) => {
    const j = i + d;
    if (j < 0 || j >= f.photos.length) return;
    const arr = [...f.photos];
    [arr[i], arr[j]] = [arr[j], arr[i]];
    set("photos", arr);
  };
  // Kâr = satış − maliyet. Maliyet boşsa ürünün indirimli fiyatından (prodCost) türet, o da yoksa kâr 0.
  const lineTRY = (it, field) => {
    const q = serviceItemQty(it.qty);
    const v = parseFloat(it[field]) || 0;
    const rate = it.currency && it.currency !== "TRY" ? (parseFloat(it.rate) || 1) : 1;
    return v * q * rate;
  };
  const prodCostUnit = (name) => {
    const c = prodCost && prodCost[String(name || "").trim().toLocaleLowerCase("tr")];
    return c != null ? c : null;
  };
  const liveRates = useRates(open);
  const unitCostTRY = (it) => (parseFloat(it.unit_cost) || 0) * serviceCostRate(it, it.currency && it.currency !== "TRY" ? (parseFloat(it.rate) || 1) : 1, liveRates);
  const costLineTRY = (it) => {
    if (it.header) return 0;
    if (it.unit_cost !== "" && it.unit_cost != null) return unitCostTRY(it) * serviceItemQty(it.qty);
    if (isLaborItem(it)) return 0;
    const pc = prodCostUnit(it.name);
    if (pc != null) return pc * (serviceItemQty(it.qty));
    return lineTRY(it, "unit_price");
  };
  const costTotal = useMemo(
    () => f.items.reduce((a, it) => a + costLineTRY(it), 0),
    [f.items, prodCost]
  );
  // İndirim ₺ (servis indirimi tutar olarak saklanır; % bilgi amaçlı türetilir)
  const discount = Math.min(total, Math.max(0, parseFloat(f.discount_amount) || 0));
  const net = total - discount;
  const kdv = serviceKdvAmount(net, f); // KDV kâra girmez (brüt kazanç net üstünden)
  const discPct = total > 0 ? (discount / total) * 100 : 0;
  const onDiscPct = (v) => {
    const p = Math.min(100, Math.max(0, parseFloat(v) || 0));
    set("discount_amount", p > 0 && total > 0 ? String(Math.round(total * p) / 100) : "");
  };
  const laborTotal = f.items.reduce((a, it) => a + (!it.gift && (it.unit_cost !== "" && it.unit_cost != null ? parseFloat(it.unit_cost) === 0 : isLaborItem(it)) ? lineTRY(it, "unit_price") : 0), 0);
  // Tekrar gelen müşteri: eski servis kayıtlarından ad önerisi → telefon/araç/plaka doldur (sadece yeni kayıt)
  const [picked, setPicked] = useState(false);
  const suggestions = useMemo(() => {
    const s = (f.customer_name || "").trim().toLocaleLowerCase("tr");
    if (editing || picked || s.length < 2) return [];
    const seen = new Set();
    const out = [];
    const past = [...(cache.get("services") || cache.get("dashboard")?.services || [])].sort((a, b) => String(b.arrival_date || "").localeCompare(String(a.arrival_date || "")));
    for (const x of past) {
      const n = (x.customer_name || "").trim();
      const key = n.toLocaleLowerCase("tr");
      if (!n || seen.has(key) || !key.includes(s) || key === s && !x.phone && !x.plate) continue;
      seen.add(key);
      out.push(x);
      if (out.length >= 4) break;
    }
    return out;
  }, [f.customer_name, editing, picked]);
  const pickCustomer = (x) => {
    setF((p) => ({
      ...p,
      customer_name: x.customer_name,
      phone: p.phone || x.phone || "",
      vehicle_brand: p.vehicle_brand || x.vehicle_brand || "",
      vehicle_model: p.vehicle_model || x.vehicle_model || "",
      plate: p.plate || x.plate || "",
      is_trailer: p.is_trailer || !!x.is_trailer,
    }));
    setPicked(true);
  };
  const updItem = (i, k, v) => set("items", f.items.map((it, j) => {
    if (j !== i) return it;
    const n = { ...it, [k]: v };
    // Girilmiş maliyet, satış para birimi değişince eski birimde kalır
    if (k === "currency" && !it.cost_currency && it.unit_cost !== "" && it.unit_cost != null) { n.cost_currency = it.currency || "TRY"; n.cost_rate = it.rate ?? ""; }
    if (k === "cost_currency") n.cost_rate = v !== "TRY" && liveRates[v] > 0 ? (Math.floor(Number(liveRates[v]) * 100 + 1e-9) / 100).toFixed(2) : "";
    return n;
  }));
  const delItem = (i) => set("items", removeItemWithSubs(f.items, i)); // ana kalem alt kalemleriyle gider
  const addSubItem = (i) => set("items", insertSubItem(f.items, i, { name: "", qty: 1, unit_price: "", unit_cost: "", currency: "TRY" }));
  const addHeader = () => set("items", [...f.items, newHeaderItem("")]);
  // Tutamakta kısa bekleme (150ms) → sayfa kaydırması ile karışmaz
  const dndSensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 8 } })
  );
  const onDragEnd = ({ active, over }) => {
    if (!over || active.id === over.id) return;
    setF((p) => {
      const ids = p.items.map(itemKey);
      return { ...p, items: moveServiceItem(p.items, ids.indexOf(active.id), ids.indexOf(over.id)) };
    });
  };
  const lineGross = (it) => (it.gift ? 0 : (parseFloat(it.unit_price) || 0) * serviceItemQty(it.qty) * (it.currency && it.currency !== "TRY" ? (parseFloat(it.rate) || 1) : 1));

  const onFiles = async (files) => {
    if (!files?.length) return;
    setImgBusy(true);
    try {
      const arr = [];
      for (const file of Array.from(files)) {
        try { arr.push(await compressImage(file)); } catch {}
      }
      set("photos", [...f.photos, ...arr]);
    } finally {
      setImgBusy(false);
    }
  };

  const save = async () => {
    if (!f.customer_name.trim()) { toast.error("Müşteri adı gerekli"); return; }
    setBusy(true);
    try {
      const { fromQuote, ...rest } = f;
      const payload = {
        ...rest,
        discount_amount: discount,
        discount_percent: Math.round(discPct * 100) / 100,
        kdv_enabled: !!f.kdv_enabled,
        kdv_rate: serviceKdvRate({ ...f, kdv_enabled: true }),
        // Masaüstü ile aynı: boş → null (backend None = dokunma)
        warranty_months: f.warranty_months !== "" && f.warranty_months != null ? Math.max(0, parseInt(f.warranty_months, 10) || 0) : null,
        warranty_note: (f.warranty_note || "").trim() || null,
        payment_account: (f.payment_account || "").trim() || null,
        customer_name: f.customer_name.trim(),
        plate: f.is_trailer ? "" : f.plate,
        items: cleanServiceItems(f.items)
          .map((it) => ({
            name: (it.name || "").trim(),
            qty: serviceItemQty(it.qty),
            unit_price: parseFloat(it.unit_price) || 0,
            unit_cost: it.unit_cost === "" || it.unit_cost == null ? null : (parseFloat(it.unit_cost) || 0),
            currency: it.currency || "TRY",
            rate: it.currency && it.currency !== "TRY" ? (parseFloat(it.rate) || null) : null,
            // Maliyet para birimi yoksa (eski kalem) satışınkine sabitlenir
            cost_currency: it.cost_currency || it.currency || "TRY",
            cost_rate: (it.cost_currency || it.currency || "TRY") === "TRY" ? null : (parseFloat(it.cost_currency ? it.cost_rate : it.rate) || parseFloat(liveRates[it.cost_currency || it.currency]) || null),
            gift: !!it.gift,
            sub: !!it.sub,
            header: !!it.header,
          })),
      };
      // Fotoğraflar değişmediyse gönderme: liste kaydından (photos alanı yok) açılan düzenleme mevcut fotoğrafları silmesin
      if (editing && (initial.photos === undefined || JSON.stringify(f.photos) === JSON.stringify(initial.photos || []))) delete payload.photos;
      const r = editing ? await servicesApi.update(initial.id, payload) : await servicesApi.create(payload);
      if (!r?._pending) toast.success(editing ? "Kayıt güncellendi" : "Servis kaydı oluşturuldu"); // kuyruktaysa outbox uyarısı gösterildi
      if (!editing && !initial?.fromQuote) { cache.set(DRAFT_KEY, null); setF(defaults()); } // taslağı temizle
      onSaved?.();
      onClose();
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Kaydedilemedi");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} onClose={guardedClose} title={editing ? "Servisi Düzenle" : "Yeni Servis"} full>
      <Group title="Müşteri">
        <Field label="Ad Soyad"><input className={inp} value={f.customer_name} onChange={(e) => { set("customer_name", e.target.value); setPicked(false); }} placeholder="Zorunlu" /></Field>
        {suggestions.length > 0 && (
          <div className="border-b border-slate-100 bg-slate-50 px-2 py-1">
            {suggestions.map((x) => (
              <button key={x.customer_name + (x.phone || "")} onClick={() => pickCustomer(x)} className="m-press flex w-full items-center justify-between gap-2 rounded-lg px-2 py-2 text-left">
                <span className="truncate text-[14px] font-semibold">{x.customer_name}</span>
                <span className="shrink-0 text-[12px] text-slate-400">{[x.plate, x.phone].filter(Boolean).join(" · ")}</span>
              </button>
            ))}
          </div>
        )}
        <Field label="Telefon" last><input className={inp} value={f.phone} onChange={(e) => set("phone", e.target.value)} onBlur={(e) => set("phone", formatPhoneTR(e.target.value))} placeholder="0…" inputMode="tel" /></Field>
      </Group>

      <Group title="Araç">
        <Field label="Çekme karavan">
          <div className="flex justify-end">
            <button onClick={() => set("is_trailer", !f.is_trailer)}
              className="relative h-7 w-12 rounded-full transition-colors"
              style={{ background: f.is_trailer ? "var(--m-primary-2)" : "#d1d5db" }}>
              <span className="absolute top-0.5 h-6 w-6 rounded-full bg-white transition-[left] duration-200 ease-out" style={{ left: f.is_trailer ? 22 : 2 }} />
            </button>
          </div>
        </Field>
        {!f.is_trailer && <Field label="Plaka"><input className={inp} value={f.plate} onChange={(e) => { keepCaret(e); set("plate", e.target.value.toLocaleUpperCase("tr")); }} onBlur={(e) => set("plate", formatPlateTR(e.target.value))} placeholder="59 …" /></Field>}
        <Field label="Marka"><input className={inp} value={f.vehicle_brand} onChange={(e) => set("vehicle_brand", e.target.value)} placeholder="—" /></Field>
        <Field label="Model" last><input className={inp} value={f.vehicle_model} onChange={(e) => set("vehicle_model", e.target.value)} placeholder="—" /></Field>
      </Group>

      <Group title="Durum & Tarih">
        <div className="border-b border-slate-100 px-3 py-2.5">
          <div className="m-seg flex">
            {STATUSES.map((s) => (
              <button key={s.key} data-on={f.status === s.key} onClick={() => setF((p) => ({ ...p, status: s.key, delivery_date: s.key === "delivered" && !p.delivery_date ? today() : p.delivery_date }))}
                className="m-seg-item flex-1 py-1.5 text-[13px] font-semibold"
                style={{ color: f.status === s.key ? "var(--m-primary)" : "var(--m-ink-2)" }}>
                {s.label}
              </button>
            ))}
          </div>
        </div>
        <Field label="Geliş"><input type="date" className={inp} value={f.arrival_date} onChange={(e) => set("arrival_date", e.target.value)} /></Field>
        <Field label="Teslim" last><input type="date" className={inp} value={f.delivery_date} onChange={(e) => set("delivery_date", e.target.value)} /></Field>
      </Group>

      <Group title="Yapılan İşlemler">
        <textarea rows={3} className="w-full resize-none bg-transparent px-4 py-3 text-[15px] placeholder:text-slate-300"
          value={f.operations} onChange={(e) => set("operations", e.target.value)} placeholder="Solar montaj, akü değişimi…" />
      </Group>

      <datalist id="mz-item-names">{itemNames.map((n) => <option key={n} value={n} />)}</datalist>
      <Group title="Parça / İşlem Kalemleri">
        {f.items.length === 0 && <div className="px-4 py-3 text-[13px] text-slate-400">Kalem yok</div>}
        <datalist id="mz-category-names">{CATEGORY_SUGGESTIONS.map((n) => <option key={n} value={n} />)}</datalist>
        <DndContext sensors={dndSensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={f.items.map(itemKey)} strategy={verticalListSortingStrategy}>
        {f.items.map((it, i) => (
          <SortableItem key={itemKey(it)} id={itemKey(it)} className={`border-b border-slate-100 py-2 pr-3 last:border-0 ${it.header ? "bg-emerald-50 pl-1" : it.sub ? "bg-slate-50 pl-5" : "bg-white pl-1"}`}>{(dragListeners) => {
            const grip = <button type="button" {...dragListeners} aria-label="Sürükleyip taşı" className="flex h-8 w-6 shrink-0 items-center justify-center text-slate-300" style={{ touchAction: "none" }}><GripVertical className="h-4 w-4" /></button>;
            if (it.header) return (
              <div className="flex items-center gap-2">
                {grip}
                <input className="min-w-0 flex-1 rounded-lg bg-white/80 px-2 py-1.5 text-[14px] font-extrabold uppercase tracking-wide text-emerald-800 placeholder:normal-case placeholder:font-normal placeholder:text-slate-400" value={it.name} onChange={(e) => updItem(i, "name", e.target.value)} placeholder="Kategori (Elektrik, Su…)" list="mz-category-names" autoFocus={!it.name} />
                <span className="m-tnum shrink-0 text-[13px] font-bold text-emerald-800">₺{money(categorySubtotal(f.items, i, lineGross))}</span>
                <button onClick={() => delItem(i)} aria-label="Başlığı sil (kalemler kalır)" className="m-press shrink-0 text-rose-400"><Trash2 className="h-4 w-4" /></button>
              </div>
            );
            return (<>
            <div className="flex items-center gap-2">
              {grip}
              {it.sub && <CornerDownRight className="h-4 w-4 shrink-0 text-slate-400" aria-label="Alt kalem" />}
              <input className="min-w-0 flex-1 rounded-lg bg-slate-100 px-2 py-1.5 text-[14px] text-slate-800 placeholder:text-slate-400" value={it.name} onChange={(e) => updItem(i, "name", e.target.value)} placeholder={it.sub ? "Alt kalem (işçilik…)" : "Ürün / işlem adı"} list="mz-item-names" autoFocus={i === focusItem} />
              {!it.sub && <button onClick={() => addSubItem(i)} aria-label="Alt kalem ekle" title="Alt kalem ekle" className="m-press shrink-0" style={{ color: "var(--m-ink-2)", opacity: 0.5 }}><CornerDownRight className="h-4 w-4" /></button>}
              <button onClick={() => updItem(i, "gift", !it.gift)} aria-label={it.gift ? "Hediyeyi kaldır" : "Hediye et"} className="m-press shrink-0" style={{ color: it.gift ? "#059669" : "var(--m-ink-2)", opacity: it.gift ? 1 : 0.5 }}><Gift className="h-4 w-4" /></button>
              <button onClick={() => delItem(i)} className="m-press shrink-0 text-rose-400"><Trash2 className="h-4 w-4" /></button>
            </div>
            <div className="pl-8">
            <div className="mt-1 flex items-center gap-2">
              <input type="number" min="0" className="w-12 rounded-lg bg-slate-100 px-2 py-1 text-center text-[13px] m-tnum" value={it.qty} onChange={(e) => updItem(i, "qty", e.target.value)} placeholder="Adet" />
              <input type="number" min="0" className="min-w-0 flex-1 rounded-lg bg-slate-100 px-2 py-1 text-right text-[13px] m-tnum" value={it.unit_price} onChange={(e) => updItem(i, "unit_price", e.target.value)} placeholder="Satış" />
              <select className="rounded-lg bg-slate-100 px-1.5 py-1 text-[13px]" value={it.currency} onChange={(e) => updItem(i, "currency", e.target.value)}>
                <option value="TRY">₺</option><option value="EUR">€</option><option value="USD">$</option>
              </select>
            </div>
            {it.gift && <div className="mt-1 text-[12px] font-bold" style={{ color: "#059669" }}>🎁 Hediye — toplama girmez</div>}
            {showProfit && (
              <div className="mt-1 flex items-center gap-2">
                <span className="text-[12px] text-slate-400">Geliş</span>
                <input type="number" min="0" inputMode="decimal" className="w-24 rounded-lg bg-slate-100 px-2 py-1 text-right text-[13px] m-tnum" value={it.unit_cost ?? ""} onChange={(e) => updItem(i, "unit_cost", e.target.value)} placeholder="birim" />
                <select aria-label="Maliyet para birimi" className="rounded-lg bg-slate-100 px-1.5 py-1 text-[13px]" value={it.cost_currency || it.currency || "TRY"} onChange={(e) => updItem(i, "cost_currency", e.target.value)}>
                  <option value="TRY">₺</option><option value="EUR">€</option><option value="USD">$</option>
                </select>
                {(it.cost_currency || it.currency || "TRY") !== "TRY" && it.unit_cost !== "" && it.unit_cost != null && <span className="m-tnum text-[12px] text-slate-400">≈ ₺{money(unitCostTRY(it))}</span>}
              </div>
            )}
            {it.currency && it.currency !== "TRY" && (
              <div className="mt-1 flex items-center gap-2">
                <span className="text-[12px] text-slate-400">Kur (1 {it.currency === "USD" ? "$" : "€"} = ₺)</span>
                <input type="number" min="0" inputMode="decimal" className="w-20 rounded-lg bg-slate-100 px-2 py-1 text-right text-[13px] m-tnum" value={it.rate ?? ""} onChange={(e) => updItem(i, "rate", e.target.value)} placeholder="kur" />
                <span className="m-tnum ml-auto text-[12px] font-semibold text-slate-500">₺{money((parseFloat(it.unit_price) || 0) * (serviceItemQty(it.qty)) * (parseFloat(it.rate) || 0))}</span>
              </div>
            )}
            </div>
            </>);
          }}</SortableItem>
        ))}
        </SortableContext>
        </DndContext>
        <div className="border-t border-slate-100 px-3 pt-2.5">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input value={catQ} onChange={(e) => setCatQ(e.target.value)} placeholder="Katalogdan ürün ekle" className="w-full rounded-xl bg-slate-100 py-2 pl-9 pr-3 text-[14px] placeholder:text-slate-400" />
          </div>
          {catResults.length > 0 && (
            <div className="mt-1 max-h-56 overflow-y-auto">
              {catResults.map((p) => (
                <button key={p.id} onClick={() => addFromCatalog(p)} className="m-press flex w-full items-center justify-between gap-2 border-b border-slate-50 px-1 py-2 text-left last:border-0">
                  <span className="truncate text-[14px]">{p.name}</span>
                  <span className="m-tnum shrink-0 text-[13px] font-semibold" style={{ color: "var(--m-primary)" }}>₺{money(p.list_price_try)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="flex">
          <button onClick={() => setPickOpen(true)} className="m-press flex flex-1 items-center justify-center gap-1.5 px-3 py-3 text-[14px] font-semibold" style={{ color: "var(--m-primary-2)" }}>
            <Search className="h-4 w-4" /> Katalog
          </button>
          <button onClick={addItem} className="m-press flex flex-1 items-center justify-center gap-1.5 px-3 py-3 text-[14px] font-semibold" style={{ color: "var(--m-primary-2)" }}>
            <Plus className="h-4 w-4" /> Kalem Ekle
          </button>
          {/* İşçilik: geliş 0 → tamamı kâr (Brüt kazanç özetinde ayrı satır) */}
          <button onClick={() => set("items", [...f.items, { name: "İşçilik", qty: 1, unit_price: "", unit_cost: 0, currency: "TRY" }])} className="m-press flex flex-1 items-center justify-center gap-1.5 px-4 py-3 text-[14px] font-semibold" style={{ color: "var(--m-primary-2)" }}>
            <Plus className="h-4 w-4" /> İşçilik
          </button>
          <button onClick={addHeader} className="m-press flex flex-1 items-center justify-center gap-1.5 px-3 py-3 text-[14px] font-semibold" style={{ color: "var(--m-primary-2)" }}>
            <Tags className="h-4 w-4" /> Kategori
          </button>
        </div>
        {total > 0 && (
          <div className="space-y-1.5 border-t border-slate-100 px-4 py-2.5">
            <div className="flex items-center justify-between text-[13px]">
              <span className="text-slate-500">Ara toplam</span>
              <span className="m-tnum font-semibold">₺{money(total)}</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="flex-1 text-[13px] text-slate-500">İskonto</span>
              <div className="relative w-20">
                <input key={`p-${Math.round(discPct * 100)}`} defaultValue={discount > 0 ? String(Math.round(discPct * 100) / 100) : ""} onBlur={(e) => onDiscPct(e.target.value)} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} inputMode="decimal" placeholder="%" className="w-full rounded-lg bg-slate-100 py-1 pl-2 pr-5 text-right text-[13px] m-tnum" />
                <span className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[12px] text-slate-400">%</span>
              </div>
              <div className="relative w-28">
                <span className="absolute left-2 top-1/2 -translate-y-1/2 text-[12px] text-slate-400">₺</span>
                <input value={f.discount_amount} onChange={(e) => set("discount_amount", e.target.value)} inputMode="decimal" placeholder="0" className="w-full rounded-lg bg-slate-100 py-1 pl-5 pr-2 text-right text-[13px] m-tnum" />
              </div>
            </div>
            <div className="flex items-center justify-between pt-1">
              <div className="flex items-center gap-2">
                <span className="text-[13px] font-semibold text-slate-500">Net toplam</span>
                <button onClick={() => setShowProfit((v) => !v)} aria-label="Göster/Gizle" className="m-press flex h-5 w-5 items-center justify-center" style={{ opacity: showProfit ? 0.9 : 0.28 }}>
                  {showProfit ? <EyeOff className="h-3.5 w-3.5" style={{ color: "var(--m-primary-2)" }} /> : <Eye className="h-3.5 w-3.5" style={{ color: "var(--m-ink-2)" }} />}
                </button>
              </div>
              <span className="m-tnum text-[16px] font-extrabold" style={{ color: "var(--m-primary)" }}>₺{money(net)}</span>
            </div>
            <div className="flex items-center gap-2">
              <label className="flex flex-1 items-center gap-2 text-[13px] text-slate-500">
                <input type="checkbox" checked={!!f.kdv_enabled} onChange={(e) => set("kdv_enabled", e.target.checked)} className="h-4 w-4" style={{ accentColor: "var(--m-primary-2)" }} />
                KDV ekle
              </label>
              {f.kdv_enabled && (
                <div className="relative w-20">
                  <input value={f.kdv_rate} onChange={(e) => set("kdv_rate", e.target.value)} inputMode="decimal" aria-label="KDV oranı" className="w-full rounded-lg bg-slate-100 py-1 pl-2 pr-5 text-right text-[13px] m-tnum" />
                  <span className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[12px] text-slate-400">%</span>
                </div>
              )}
            </div>
            {f.kdv_enabled && (
              <>
                <div className="flex items-center justify-between text-[13px]">
                  <span className="text-slate-500">KDV (%{serviceKdvRate(f)})</span>
                  <span className="m-tnum font-semibold">₺{money(kdv)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[13px] font-semibold text-slate-500">Genel toplam (KDV dahil)</span>
                  <span className="m-tnum text-[16px] font-extrabold" style={{ color: "var(--m-primary)" }}>₺{money(net + kdv)}</span>
                </div>
              </>
            )}
            {showProfit && (
              <div className="mt-1 space-y-1 rounded-xl bg-emerald-50 px-3 py-2 text-[12px]">
                <div className="flex justify-between"><span className="text-slate-500">Geliş (maliyet) toplamı</span><span className="m-tnum">₺{money(costTotal)}</span></div>
                {laborTotal > 0 && <div className="flex justify-between"><span className="text-slate-500">İşçilik (tamamı kâr)</span><span className="m-tnum">₺{money(laborTotal)}</span></div>}
                {discount > 0 && <div className="flex justify-between"><span className="text-slate-500">İndirim (müşteriye)</span><span className="m-tnum" style={{ color: "#e11d48" }}>−₺{money(discount)}</span></div>}
                <div className="flex justify-between text-[13px] font-bold" style={{ color: net - costTotal >= 0 ? "var(--m-primary-2)" : "#e11d48" }}>
                  <span>Brüt kazanç</span>
                  <span className="m-tnum">₺{money(net - costTotal)}{net > 0 ? ` · %${Math.round(((net - costTotal) / net) * 100)}` : ""}</span>
                </div>
              </div>
            )}
          </div>
        )}
      </Group>

      <Group title="Fotoğraflar">
        <div className="p-3">
          <div className="grid grid-cols-3 gap-2">
            {f.photos.map((src, i) => (
              <div key={i} className="relative aspect-square overflow-hidden rounded-xl bg-slate-100">
                <img src={src} alt="" className="m-img h-full w-full object-cover" />
                <button onClick={() => set("photos", f.photos.filter((_, j) => j !== i))}
                  className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-black/55 text-white">
                  <X className="h-3.5 w-3.5" />
                </button>
                <span className="absolute left-1 top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-black/55 px-1 text-[11px] font-bold text-white">{i + 1}</span>
                {f.photos.length > 1 && (
                  <div className="absolute inset-x-1 bottom-1 flex justify-between">
                    <button onClick={() => movePhoto(i, -1)} disabled={i === 0} aria-label="Öne al"
                      className="flex h-7 w-7 items-center justify-center rounded-full bg-black/55 text-white disabled:opacity-0">
                      <ChevronLeft className="h-4 w-4" />
                    </button>
                    <button onClick={() => movePhoto(i, 1)} disabled={i === f.photos.length - 1} aria-label="Sona al"
                      className="flex h-7 w-7 items-center justify-center rounded-full bg-black/55 text-white disabled:opacity-0">
                      <ChevronRight className="h-4 w-4" />
                    </button>
                  </div>
                )}
              </div>
            ))}
            <button onClick={() => fileRef.current?.click()} disabled={imgBusy}
              className="m-press flex aspect-square flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed border-slate-200 text-slate-400">
              {imgBusy ? <Loader2 className="h-6 w-6 animate-spin" /> : <Camera className="h-6 w-6" />}
              <span className="text-[11px] font-semibold">Ekle</span>
            </button>
          </div>
          <input ref={fileRef} type="file" accept="image/*" multiple className="hidden" onChange={(e) => { onFiles(e.target.files); e.target.value = ""; }} />
        </div>
      </Group>

      <Group title="Garanti & Ödeme">
        <Field label="Garanti (ay)"><input type="number" min="0" inputMode="numeric" className={inp} value={f.warranty_months} onChange={(e) => set("warranty_months", e.target.value)} placeholder="—" /></Field>
        <Field label="Garanti notu"><input className={inp} value={f.warranty_note} onChange={(e) => set("warranty_note", e.target.value)} placeholder="Kapsam…" /></Field>
        <Field label="Ödeme hesabı" last><input className={inp} value={f.payment_account} onChange={(e) => set("payment_account", e.target.value)} placeholder="IBAN / not (PDF'te yok)" /></Field>
      </Group>

      <Group title="Notlar">
        <button onClick={() => setNotesOpen(true)} className="m-press block w-full px-4 py-3 text-left">
          {f.notes
            ? <span className="line-clamp-6 whitespace-pre-wrap text-[15px] leading-relaxed text-slate-800">{f.notes}</span>
            : <span className="text-[15px] text-slate-400">Not eklemek için dokunun…</span>}
        </button>
      </Group>
      <ProductPickerSheet open={pickOpen} onClose={() => setPickOpen(false)} onAdd={addPicked} title="Servise Ürün Ekle" addLabel="Ekle" />
      <Sheet open={notesOpen} onClose={() => setNotesOpen(false)} title="Notlar" full>
        <div className="flex h-full flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-[12px] text-slate-400">Her satır • ile başlar. Boş satırda Enter listeyi bitirir.</span>
            <button onClick={() => setNotesOpen(false)} className="m-press rounded-full px-3 py-1.5 text-[14px] font-bold text-white" style={{ background: "var(--m-grad)" }}>Tamam</button>
          </div>
          <BulletTextarea autoFocus value={f.notes} onChange={(v) => set("notes", v)} placeholder="Ek not…"
            className="min-h-[45dvh] w-full flex-1 resize-none rounded-2xl bg-white p-4 text-[16px] leading-relaxed text-slate-800 placeholder:text-slate-400" />
        </div>
      </Sheet>

      <div className="sticky bottom-0 mt-4 pb-2 pt-2">
        <button onClick={save} disabled={busy}
          className="m-press flex w-full items-center justify-center gap-2 rounded-2xl py-3.5 text-[16px] font-bold text-white disabled:opacity-60"
          style={{ background: "var(--m-grad)" }}>
          {busy && <Loader2 className="h-5 w-5 animate-spin" />}
          {editing ? "Kaydet" : "Servis Kaydı Oluştur"}
        </button>
        {!editing && (
          <button onClick={clearDraft} className="m-press mt-2 w-full py-2 text-[13px] font-semibold text-slate-400">
            Taslağı Temizle
          </button>
        )}
      </div>
    </Sheet>
  );
}
