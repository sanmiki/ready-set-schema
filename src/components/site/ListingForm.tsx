import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Baby, ImagePlus, Loader2, User, UserRound, Users, X } from "lucide-react";
import { CategoryCombobox } from "./CategoryCombobox";
import { LegalConsent } from "./LegalConsent";
import { conditionLabel, formatPrice } from "@/lib/labels";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useSession } from "@/hooks/useSession";
import { supabase } from "@/integrations/supabase/client";
import { BUCKET, MAX_PHOTOS, productImagePath, validatePhoto } from "@/lib/media";
import { CITIES, CONDITIONS, SIZES } from "@/lib/labels";
import { getMyListingContact, saveListingContact } from "@/lib/contact.functions";
import { contactPhoneError, normalizeGeorgianPhone } from "@/lib/phone";
import { useQuery } from "@tanstack/react-query";
import { createListing, deleteListing, finalizeListing, setListingImages, updateListing } from "@/lib/seller.functions";
import type { Category, Listing } from "@/lib/types";
import { formatTetri } from "@/lib/pricing";
import { getPromotionPrices } from "@/lib/promotions.functions";
import { DURATIONS, TIERS, quoteLines, quoteTotal, type BumpMode, type PromotionChoice } from "@/lib/promotions";
import { cn } from "@/lib/utils";
import { myWalletQuery } from "@/lib/queries";
import { audienceRequired, categoryNotAllowed, firstMessage, listingFieldsSchema, type ListingFields } from "@/lib/validation";
import { LEGAL_CONSENT_REQUIRED } from "@/lib/legal";
import { getListingCheckout, prepareListingCheckout, startCardPayment } from "@/lib/payments.functions";
import { publishWithBalance } from "@/lib/monetization.functions";
import { myMonetizationQuery } from "@/lib/queries";
import { PUBLICATION_METHOD_LABEL } from "@/lib/pricing";
import { defaultPromotion } from "@/lib/listing-checkout";

const selectClass =
  "h-11 w-full rounded-xl border border-input bg-card px-3 text-sm outline-none transition-colors hover:border-primary/40 focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-ring/20";
const fieldClass = "mt-1.5 h-11 rounded-xl transition-colors hover:border-primary/40 focus-visible:border-primary focus-visible:ring-ring/20";

const SECTIONS = [
  { id: "sec-photos", label: "ფოტოები" },
  { id: "sec-basics", label: "ძირითადი ინფორმაცია" },
  { id: "sec-details", label: "კატეგორია და მდგომარეობა" },
  { id: "sec-price", label: "ფასი და მდებარეობა" },
  { id: "sec-contact", label: "საკონტაქტო" },
  { id: "sec-promo", label: "პრომო სერვისები" },
  { id: "sec-summary", label: "ჯამი" },
] as const;

const AUDIENCES = [
  { value: "men", label: "კაცი", Icon: User },
  { value: "women", label: "ქალი", Icon: UserRound },
  { value: "kids", label: "ბავშვი", Icon: Baby },
  { value: "unisex", label: "უნისექსი", Icon: Users },
] as const;

function Section({ id, title, hint, children }: { id: string; title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section id={id} className="surface scroll-mt-28 p-5 sm:p-7">
      <h2 className="font-sans text-base font-semibold tracking-tight">{title}</h2>
      {hint && <p className="mt-1 text-sm text-muted-foreground">{hint}</p>}
      <div className="mt-5">{children}</div>
    </section>
  );
}

// The price field is edited as text and coerced by the schema on submit.
type FormValues = Omit<ListingFields, "price"> & { price: string };

// Shared by the publish form and the edit form: fields, photos, validation and
// the save-to-database flow.
export function ListingForm({
  mode,
  listing,
  categories,
}: {
  mode: "create" | "edit";
  listing?: Listing | undefined;
  categories: Category[];
}) {
  const { user } = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const startPayment = useServerFn(startCardPayment);
  const payFromBalance = useServerFn(publishWithBalance);
  const [payMethod, setPayMethod] = useState<"balance" | "card">("card");
  const prepareCheckout = useServerFn(prepareListingCheckout);
  const savedCheckout = useQuery({ queryKey: ["listing-checkout", listing?.id], queryFn: () => getListingCheckout({ data: { productId: listing?.id ?? "" } }), enabled: mode === "edit" && listing?.status === "draft" });
  const checkoutDraft = mode === "create" || (listing?.status === "draft" && !savedCheckout.data?.published);

  const [values, setValues] = useState<FormValues>(() => ({
    title: listing?.title ?? "",
    description: listing?.description ?? "",
    brand: listing?.brand ?? "",
    size: listing?.size ?? "",
    color: listing?.color ?? "",
    condition: listing?.condition ?? "good",
    price: listing ? String(listing.price) : "",
    city: listing?.city ?? "",
    neighborhood: listing?.neighborhood ?? "",
    categorySlug: listing?.category?.slug ?? "",
    audience: listing?.audience ?? "",
  }));
  const [phone, setPhone] = useState<string | null>(null);
  const [phoneAttempted, setPhoneAttempted] = useState(false);
  const [whatsapp, setWhatsapp] = useState<boolean | null>(null);
  const { data: contact } = useQuery({
    queryKey: ["my-listing-contact", user?.id ?? null, listing?.id ?? "new"],
    queryFn: () => getMyListingContact({ data: { productId: listing?.id } }),
    enabled: !!user,
  });
  const phoneValue = phone ?? contact?.phone ?? "";
  const phoneValid = !!normalizeGeorgianPhone(phoneValue);
  const publishing = mode === "create" || listing?.status === "active";
  const phoneError = contactPhoneError(phoneValue, publishing);
  const visiblePhoneError = phoneAttempted ? phoneError : null;
  const whatsappOn = phoneValid && (whatsapp ?? contact?.whatsapp ?? false);
  const [newPhotos, setNewPhotos] = useState<File[]>([]);
  const [keptPhotos, setKeptPhotos] = useState<Listing["images"]>(listing?.images ?? []);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [promo, setPromo] = useState<PromotionChoice>(defaultPromotion);
  const [legalAccepted, setLegalAccepted] = useState(false);
  const [consentKey, setConsentKey] = useState(() => crypto.randomUUID());
  const { data: walletForConsent } = useQuery(myWalletQuery(user?.id ?? null));
  const { data: pricesForConsent } = useQuery({ queryKey: PRICES_KEY, queryFn: () => getPromotionPrices() });
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    if (!restored && savedCheckout.isSuccess) {
      if (savedCheckout.data) setPromo(savedCheckout.data.choice);
      setRestored(true);
    }
  }, [savedCheckout.isSuccess, savedCheckout.data, restored]);
  const paidConsentRequired = checkoutDraft && ((walletForConsent?.nextFee ?? 0) > 0 || hasPaidPromo(promo));
  const pricingLoading = checkoutDraft && (!walletForConsent || !pricesForConsent || (mode === "edit" && !restored));

  const totalPhotos = keptPhotos.length + newPhotos.length;
  const firstNew = newPhotos[0];
  const [previewSrc, setPreviewSrc] = useState<string | null>(null);
  useEffect(() => {
    if (keptPhotos[0]?.src) {
      setPreviewSrc(keptPhotos[0].src);
      return;
    }
    if (!firstNew) {
      setPreviewSrc(null);
      return;
    }
    const url = URL.createObjectURL(firstNew);
    setPreviewSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [keptPhotos, firstNew]);

  function setField<K extends keyof FormValues>(key: K, value: FormValues[K]) {
    setValues((current) => ({ ...current, [key]: value }));
  }

  function addFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    const incoming = Array.from(files);
    const accepted: File[] = [];
    for (const file of incoming) {
      const problem = validatePhoto(file);
      if (problem) {
        toast.error(problem);
        continue;
      }
      if (totalPhotos + accepted.length >= MAX_PHOTOS) {
        toast.error(`მაქსიმუმ ${MAX_PHOTOS} ფოტოა შესაძლებელი.`);
        break;
      }
      accepted.push(file);
    }
    if (accepted.length > 0) setNewPhotos((current) => [...current, ...accepted]);
  }

  async function uploadNewFiles(productId: string): Promise<string[]> {
    if (!user) throw new Error("no session");
    const paths: string[] = [];
    for (const [index, file] of newPhotos.entries()) {
      const path = productImagePath(user.id, productId, keptPhotos.length + index, file);
      const { error: uploadError } = await supabase.storage
        .from(BUCKET)
        .upload(path, file, { contentType: file.type || "image/jpeg", upsert: false });
      if (uploadError) throw uploadError;
      paths.push(path);
    }
    return paths;
  }

  const legacyCategory =
    values.categorySlug && categoryNotAllowed(values.categorySlug)
      ? (categories.find((c) => c.slug === values.categorySlug) ?? null)
      : null;

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const saveOnly = submitter instanceof HTMLButtonElement && submitter.name === "saveDraft";
    setError(null);
    setPhoneAttempted(true);

    const parsed = listingFieldsSchema.safeParse(values);
    if (!parsed.success) {
      const message = firstMessage(parsed.error);
      setError(message);
      toast.error(message);
      return;
    }

    const audienceError = mode === "create" ? audienceRequired(values) : null;
    if (audienceError) {
      setError(audienceError);
      toast.error(audienceError);
      document.getElementById("audience")?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }

    const categoryError = categoryNotAllowed(values.categorySlug);
    if (categoryError) {
      setError(categoryError);
      toast.error(categoryError);
      document.getElementById("category")?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }

    if (totalPhotos === 0) {
      const message = "ატვირთეთ ერთი ფოტო მაინც.";
      setError(message);
      toast.error(message);
      return;
    }

    const submitPhoneError = contactPhoneError(phoneValue, publishing || (checkoutDraft && !saveOnly));
    if (submitPhoneError) {
      setError(submitPhoneError);
      toast.error(submitPhoneError);
      document.getElementById("phone")?.scrollIntoView({ behavior: "smooth", block: "center" });
      document.getElementById("phone")?.focus({ preventScroll: true });
      return;
    }

    if (!saveOnly && paidConsentRequired && !legalAccepted) {
      setError(LEGAL_CONSENT_REQUIRED);
      toast.error(LEGAL_CONSENT_REQUIRED);
      document.getElementById("sec-summary")?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }

    setBusy(true);
    try {
      if (mode === "create") {
        const created = await createListing({ data: parsed.data });
        if (!created.ok) {
          setError(created.message);
          toast.error(created.message);
          return;
        }

        let uploaded: string[] = [];
        try {
          uploaded = await uploadNewFiles(created.id);
        } catch {
          await deleteListing({ data: { id: created.id } });
          const message = "ფოტოს ატვირთვა ვერ მოხერხდა. სცადეთ თავიდან.";
          setError(message);
          toast.error(message);
          return;
        }

        const contactSaved = await saveListingContact({
          data: { productId: created.id, phone: phoneValue, whatsapp: whatsappOn },
        });
        if (!contactSaved.ok) {
          toast.error(contactSaved.message);
          await queryClient.invalidateQueries();
          navigate({ to: "/my-items" });
          return;
        }

        const published = await finalizeListing({
          data: { id: created.id, paths: uploaded, publish: true, promo, legalConsent: { accepted: legalAccepted, key: consentKey } },
        });
        if (!published.ok) {
          // The listing is saved as a draft; retry from "my items" instead of creating a duplicate.
          toast.error(published.message);
          await queryClient.invalidateQueries();
          navigate({ to: "/my-items" });
          return;
        }

        await queryClient.invalidateQueries();
        if ("pending" in published && published.pending) {
          if (!legalAccepted) { toast.error(LEGAL_CONSENT_REQUIRED); navigate({ to: "/sell/$id", params: { id: created.id } }); return; }
          if (payMethod === "balance") {
            const r = await payFromBalance({ data: { productId: created.id, legalConsent: { accepted: true, key: consentKey } } });
            await queryClient.invalidateQueries();
            if (r.ok) { toast.success("ნივთი გამოქვეყნდა"); navigate({ to: "/product/$id", params: { id: created.id } }); return; }
            toast.error(r.message); navigate({ to: "/my-items" }); return;
          }
          const payment = await startPayment({ data: { service: "listing", productId: created.id, legalConsent: { accepted: true, key: consentKey } } });
          if (payment.ok) { window.location.assign(payment.url); return; }
          toast.error(payment.message);
          navigate({ to: "/my-items" });
          return;
        }
        toast.success("ნივთი გამოქვეყნდა");
        navigate({ to: "/product/$id", params: { id: created.id } });
        return;
      }

      if (!listing) return;

      const saved = await updateListing({ data: { id: listing.id, fields: parsed.data } });
      if (!saved.ok) {
        setError(saved.message);
        toast.error(saved.message);
        return;
      }

      const contactSaved = await saveListingContact({
        data: { productId: listing.id, phone: phoneValue, whatsapp: whatsappOn },
      });
      if (!contactSaved.ok) {
        setError(contactSaved.message);
        toast.error(contactSaved.message);
        return;
      }

      let uploaded: string[] = [];
      try {
        uploaded = await uploadNewFiles(listing.id);
      } catch {
        const message = "ფოტოს ატვირთვა ვერ მოხერხდა. სცადეთ თავიდან.";
        setError(message);
        toast.error(message);
        return;
      }

      const imagesSaved = await setListingImages({
        data: { id: listing.id, paths: [...keptPhotos.map((image) => image.path), ...uploaded] },
      });
      if (!imagesSaved.ok) {
        setError(imagesSaved.message);
        toast.error(imagesSaved.message);
        return;
      }

      if (checkoutDraft) {
        const quote = await prepareCheckout({ data: { productId: listing.id, choice: promo } });
        if (!quote) { setError("გადახდის მომზადება ვერ მოხერხდა."); return; }
        if (!saveOnly) {
          if (quote.total > 0) {
            if (!legalAccepted) { setError(LEGAL_CONSENT_REQUIRED); await queryClient.invalidateQueries(); return; }
            if (payMethod === "balance") {
              const r = await payFromBalance({ data: { productId: listing.id, legalConsent: { accepted: true, key: consentKey } } });
              await queryClient.invalidateQueries();
              if (!r.ok) { setError(r.message); return; }
              toast.success("ნივთი გამოქვეყნდა");
              navigate({ to: "/product/$id", params: { id: listing.id } });
              return;
            }
            const payment = await startPayment({ data: { service: "listing", productId: listing.id, legalConsent: { accepted: true, key: consentKey } } });
            if (!payment.ok) { setError(payment.message); return; }
            window.location.assign(payment.url);
            return;
          }
          const published = await finalizeListing({ data: { id: listing.id, paths: [], publish: true, promo } });
          if (!published.ok) { setError(published.message); return; }
          if (published.pending) { setError(LEGAL_CONSENT_REQUIRED); await queryClient.invalidateQueries(); return; }
        }
        await queryClient.invalidateQueries();
        navigate({ to: "/my-items" });
        return;
      }
      await queryClient.invalidateQueries();
      toast.success("ცვლილებები შენახულია");
      navigate({ to: "/product/$id", params: { id: listing.id } });
    } catch {
      toast.error("ოპერაცია ვერ მოხერხდა. შენახული მონახაზი იხილეთ „ჩემ ნივთებში“.");
      navigate({ to: "/my-items" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px] xl:grid-cols-[200px_minmax(0,1fr)_300px] xl:gap-8">
      <nav aria-label="ფორმის ნაწილები" className="hidden xl:block">
        <ol className="sticky top-24 space-y-0.5 border-l border-border text-sm">
          {SECTIONS.filter((section) => checkoutDraft || !["sec-promo", "sec-summary"].includes(section.id)).map((section) => (
            <li key={section.id}>
              <a
                href={`#${section.id}`}
                className="-ml-px block border-l-2 border-transparent py-1.5 pl-4 text-muted-foreground transition-colors hover:border-primary hover:text-foreground"
              >
                {section.label}
              </a>
            </li>
          ))}
        </ol>
      </nav>

      <div className="min-w-0 space-y-5">
      <Section id="sec-photos" title="ფოტოები" hint={`მაქსიმუმ ${MAX_PHOTOS} ფოტო, თითო 10 მბ-მდე. პირველი ფოტო ბარათზე გამოჩნდება.`}>
        <div className="grid grid-cols-3 gap-3 sm:grid-cols-4">
          {keptPhotos.map((image) => (
            <div key={image.path} className="relative aspect-square overflow-hidden rounded-xl bg-muted">
              {image.src && (
                <img src={image.src} alt="" width={200} height={200} className="h-full w-full object-cover" />
              )}
              <button
                type="button"
                onClick={() => setKeptPhotos((current) => current.filter((item) => item.path !== image.path))}
                className="absolute right-1 top-1 rounded-full bg-card/90 p-1 text-foreground transition hover:bg-card"
                aria-label="ფოტოს წაშლა"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}

          {newPhotos.map((file, index) => (
            <div key={`${file.name}-${index}`} className="relative aspect-square overflow-hidden rounded-xl bg-muted">
              <img
                src={URL.createObjectURL(file)}
                alt=""
                width={200}
                height={200}
                className="h-full w-full object-cover"
              />
              <button
                type="button"
                onClick={() => setNewPhotos((current) => current.filter((_, i) => i !== index))}
                className="absolute right-1 top-1 rounded-full bg-card/90 p-1 text-foreground transition hover:bg-card"
                aria-label="ფოტოს წაშლა"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}

          {totalPhotos < MAX_PHOTOS && (
            <label className="flex aspect-square cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-input bg-background text-xs text-muted-foreground transition-colors hover:border-primary hover:bg-sage-soft hover:text-foreground focus-within:border-primary focus-within:ring-2 focus-within:ring-ring/20">
              <ImagePlus className="h-5 w-5" aria-hidden />
              <span>ფოტოს დამატება</span>
              <span className="text-[11px]">{totalPhotos}/{MAX_PHOTOS}</span>
              <input
                type="file"
                accept="image/*"
                multiple
                className="sr-only"
                onChange={(event) => {
                  addFiles(event.target.files);
                  event.target.value = "";
                }}
              />
            </label>
          )}
        </div>
      </Section>

      <Section id="sec-basics" title="ძირითადი ინფორმაცია">
      <div className="grid gap-5 md:grid-cols-2">
        <div className="md:col-span-2">
          <Label htmlFor="title">სათაური</Label>
          <Input
            id="title"
            value={values.title}
            onChange={(event) => setField("title", event.target.value)}
            placeholder="მაგ. ჯინსის ქურთუკი Levi's"
            className={fieldClass}
          />
        </div>

        <div className="md:col-span-2">
          <Label htmlFor="description">აღწერა</Label>
          <Textarea
            id="description"
            value={values.description ?? ""}
            onChange={(event) => setField("description", event.target.value)}
            rows={5}
            placeholder="მდგომარეობა, ნაკლოვანებები, ზომის თავისებურებები…"
            className="mt-1.5 rounded-xl transition-colors hover:border-primary/40 focus-visible:border-primary focus-visible:ring-ring/20"
          />
        </div>
      </div>
      </Section>

      <Section id="sec-details" title="კატეგორია და მდგომარეობა">
      <fieldset id="audience" className="mb-6 scroll-mt-32">
        <legend className="text-sm font-medium">
          ვისთვისაა ნივთი?{mode === "create" && <span className="text-destructive"> *</span>}
        </legend>
        <div role="radiogroup" className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
          {AUDIENCES.map(({ value, label, Icon }) => {
            const selected = values.audience === value;
            return (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => setField("audience", value)}
                className={`flex flex-col items-center gap-2 rounded-xl border px-2 py-4 text-sm font-medium transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  selected
                    ? "border-primary bg-primary/10 text-foreground shadow-card"
                    : "border-border bg-card text-muted-foreground hover:border-foreground/30 hover:bg-secondary hover:text-foreground"
                }`}
              >
                <Icon className={`h-5 w-5 transition-colors duration-200 ${selected ? "text-primary" : ""}`} strokeWidth={1.6} />
                {label}
              </button>
            );
          })}
        </div>
      </fieldset>
      <div className="mb-5 grid gap-5 sm:grid-cols-2">
        <div>
          <Label htmlFor="category">კატეგორია</Label>
          <CategoryCombobox
            id="category"
            value={values.categorySlug ?? ""}
            onChange={(slug) => setField("categorySlug", slug)}
            invalidLabel={legacyCategory ? `${legacyCategory.name} — აირჩიეთ ახალი კატეგორია` : null}
            className="mt-1.5"
          />
          {legacyCategory && (
            <p className="mt-1.5 text-xs text-destructive">ამ განცხადების კატეგორია მოძველებულია — აირჩიეთ ნივთის ტიპი.</p>
          )}
        </div>

        <div>
          <Label htmlFor="condition">მდგომარეობა</Label>
          <select
            id="condition"
            value={values.condition}
            onChange={(event) => setField("condition", event.target.value as FormValues["condition"])}
            className={`${selectClass} mt-1.5`}
          >
            {CONDITIONS.map((condition) => (
              <option key={condition.value} value={condition.value}>
                {condition.label}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <Label htmlFor="brand">ბრენდი</Label>
          <Input
            id="brand"
            value={values.brand ?? ""}
            onChange={(event) => setField("brand", event.target.value)}
            placeholder="მაგ. Zara"
            className={fieldClass}
          />
        </div>

        <div>
          <Label htmlFor="size">ზომა</Label>
          <select
            id="size"
            value={values.size ?? ""}
            onChange={(event) => setField("size", event.target.value)}
            className={`${selectClass} mt-1.5`}
          >
            <option value="">არ არის მითითებული</option>
            {SIZES.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </div>

        <div>
          <Label htmlFor="color">ფერი</Label>
          <Input
            id="color"
            value={values.color ?? ""}
            onChange={(event) => setField("color", event.target.value)}
            placeholder="მაგ. ლურჯი"
            className={fieldClass}
          />
        </div>


      </div>
      </Section>

      <Section id="sec-price" title="ფასი და მდებარეობა">
      <div className="grid gap-5 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <Label htmlFor="price">ფასი (₾)</Label>
          <Input
            id="price"
            type="number"
            min={0}
            step={1}
            inputMode="numeric"
            value={values.price}
            onChange={(event) => setField("price", event.target.value)}
            className={fieldClass}
          />
        </div>

        <div>
          <Label htmlFor="city">ქალაქი</Label>
          <select
            id="city"
            value={values.city ?? ""}
            onChange={(event) => setField("city", event.target.value)}
            className={`${selectClass} mt-1.5`}
          >
            <option value="">არ არის მითითებული</option>
            {CITIES.map((city) => (
              <option key={city} value={city}>
                {city}
              </option>
            ))}
          </select>
        </div>

        <div>
          <Label htmlFor="neighborhood">უბანი ან მიახლოებითი მდებარეობა</Label>
          <Input
            id="neighborhood"
            value={values.neighborhood ?? ""}
            onChange={(event) => setField("neighborhood", event.target.value)}
            placeholder="მაგ.: ვაკე"
            className={fieldClass}
          />
          <p className="mt-1 text-xs text-muted-foreground">ზუსტ მისამართს ნუ მიუთითებთ.</p>
        </div>
      </div>
      </Section>

      <Section id="sec-contact" title="საკონტაქტო ნომერი">
        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <Label htmlFor="phone">საკონტაქტო ნომერი{publishing && <span className="text-destructive"> *</span>}</Label>
            <Input
              id="phone"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              required={publishing}
              aria-required={publishing}
              aria-invalid={visiblePhoneError ? true : undefined}
              aria-describedby={visiblePhoneError ? "phone-error" : undefined}
              value={phoneValue}
              onChange={(event) => setPhone(event.target.value)}
              onBlur={() => {
                if (publishing || phoneValue.trim()) setPhoneAttempted(true);
              }}
              placeholder="555 12 34 56"
              className={cn(fieldClass, visiblePhoneError && "border-destructive focus-visible:border-destructive focus-visible:ring-destructive/20")}
            />
            {visiblePhoneError && <p id="phone-error" role="alert" className="mt-1.5 text-xs text-destructive">{visiblePhoneError}</p>}
          </div>
          <label className="flex items-start gap-3 self-end text-sm md:col-start-2">
            <input
              type="checkbox"
              checked={whatsappOn}
              disabled={!phoneValid}
              onChange={(event) => setWhatsapp(event.target.checked)}
              className="mt-1 h-4 w-4 accent-primary"
            />
            <span>ამ ნომერზე WhatsApp-იც მაქვს</span>
          </label>
        </div>
      </Section>

      {checkoutDraft && <PromoSection choice={promo} onChange={(choice) => { setPromo(choice); setLegalAccepted(false); setConsentKey(crypto.randomUUID()); }} />}
      {checkoutDraft && <PriceSummary choice={promo} accepted={legalAccepted} onAcceptedChange={setLegalAccepted} payMethod={payMethod} onPayMethodChange={setPayMethod} />}

      {error && (
        <p role="alert" className="rounded-xl bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {error}
        </p>
      )}

      <div className="sticky bottom-0 z-10 -mx-4 flex flex-wrap items-center gap-3 border-t border-border bg-background/90 px-4 py-3 backdrop-blur-md sm:static sm:mx-0 sm:border-0 sm:bg-transparent sm:p-0 sm:backdrop-blur-none">
        <Button type="submit" size="lg" className="h-12 flex-1 rounded-full px-8 sm:flex-none" disabled={busy || pricingLoading || (paidConsentRequired && !legalAccepted)}>
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
          {checkoutDraft ? (paidConsentRequired ? "გადახდა და გამოქვეყნება" : "გამოქვეყნება") : "ცვლილებების შენახვა"}
        </Button>
        {mode === "edit" && checkoutDraft && <Button type="submit" name="saveDraft" variant="outline" disabled={busy || pricingLoading} className="rounded-full">მონახაზის შენახვა</Button>}
        <Button
          type="button"
          variant="ghost"
          size="lg"
          className="rounded-full"
          disabled={busy}
          onClick={() => navigate({ to: mode === "create" ? "/catalog" : "/my-items" })}
        >
          გაუქმება
        </Button>
      </div>
      </div>

      <aside className="hidden lg:block">
        <div className="sticky top-24">
          <p className="mb-3 text-xs font-medium uppercase tracking-wider text-muted-foreground">გადახედვა</p>
          <div className="surface overflow-hidden p-3">
            <div className="aspect-[4/5] overflow-hidden rounded-xl bg-muted">
              {previewSrc ? (
                <img src={previewSrc} alt="" className="h-full w-full object-cover" />
              ) : (
                <div className="flex h-full items-center justify-center text-xs text-muted-foreground">ფოტო არ არის</div>
              )}
            </div>
            <div className="px-1 pb-1 pt-3">
              <p className="font-semibold">{values.price ? formatPrice(values.price) : "— ₾"}</p>
              <p className="mt-0.5 line-clamp-1 text-sm">{values.title || "ნივთის სათაური"}</p>
              <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">
                {[conditionLabel(values.condition), values.city].filter(Boolean).join(" · ")}
              </p>
            </div>
          </div>
          <p className="mt-3 text-xs text-muted-foreground">ასე გამოჩნდება ნივთი კატალოგში.</p>
        </div>
      </aside>
    </form>
  );
}

// Parents first, then their children indented, so one flat list still reads as a tree.
const PRICES_KEY = ["promotion-prices"] as const;
const hasPaidPromo = (c: PromotionChoice) => c.tier !== null || c.highlight || c.bump !== "none";

function PromoSection({ choice, onChange }: { choice: PromotionChoice; onChange: (c: PromotionChoice) => void }) {
  const { data: prices } = useQuery({ queryKey: PRICES_KEY, queryFn: () => getPromotionPrices() });
  const set = (patch: Partial<PromotionChoice>) => onChange({ ...choice, ...patch });
  const card = (active: boolean) =>
    cn(
      "flex cursor-pointer items-start gap-3 rounded-2xl border bg-card p-4 text-sm transition-all duration-200 hover:border-sage",
      active ? "border-primary shadow-card ring-1 ring-primary" : "border-border",
    );
  const dot = (active: boolean) =>
    cn("mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-colors", active ? "border-primary" : "border-input");
  const gel = (t?: number) => (t == null ? "—" : formatTetri(t));

  return (
    <Section id="sec-promo" title="პრომო სერვისები" hint="არასავალდებულოა — აირჩიეთ ახლა, გამოქვეყნებამდე.">
      <div role="radiogroup" aria-label="პრომო პაკეტი" className="grid gap-3 sm:grid-cols-2">
        <label className={card(choice.tier === null)}>
          <input type="radio" name="tier" className="sr-only" checked={choice.tier === null} onChange={() => set({ tier: null })} />
          <span className={dot(choice.tier === null)}>{choice.tier === null && <span className="h-2 w-2 rounded-full bg-primary" />}</span>
          <span>
            <span className="font-medium">პრომოს გარეშე</span>
            <span className="mt-0.5 block text-xs text-muted-foreground">ჩვეულებრივი განცხადება</span>
          </span>
        </label>
        {TIERS.map((t) => {
          const active = choice.tier === t.code;
          return (
            <label key={t.code} className={card(active)}>
              <input type="radio" name="tier" className="sr-only" checked={active} onChange={() => set({ tier: t.code })} />
              <span className={dot(active)}>{active && <span className="h-2 w-2 rounded-full bg-primary" />}</span>
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline justify-between gap-2">
                  <span className="font-semibold tracking-tight">{t.name}</span>
                  <span className="text-sm font-medium">{gel(prices?.[t.code])}<span className="text-xs text-muted-foreground"> / დღე</span></span>
                </span>
                <span className="mt-1 block text-xs text-muted-foreground">{t.benefits.join(" · ")}</span>
              </span>
            </label>
          );
        })}
      </div>

      <div className="mt-6">
        <p className="text-sm font-medium">ხანგრძლივობა</p>
        <div className="mt-2 inline-flex rounded-full border border-border bg-card p-1">
          {DURATIONS.map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={choice.days === d}
              onClick={() => set({ days: d })}
              className={cn(
                "rounded-full px-4 py-1.5 text-sm transition-colors duration-200",
                choice.days === d ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {d} დღე
            </button>
          ))}
        </div>
      </div>

      <div className="mt-6 grid gap-3 sm:grid-cols-2">
        <label className={card(choice.highlight)}>
          <input type="checkbox" checked={choice.highlight} onChange={(e) => set({ highlight: e.target.checked })} className="mt-0.5 h-4 w-4 accent-[var(--color-primary)]" />
          <span>
            <span className="font-medium">ფერის გამოკვეთა</span>
            <span className="ml-1 text-muted-foreground">{gel(prices?.highlight)} / დღე</span>
            <span className="mt-0.5 block text-xs text-muted-foreground">ბარათს ნაზი გამოკვეთა დაემატება.</span>
          </span>
        </label>
        <div className={card(choice.bump !== "none")}>
          <input
            type="checkbox"
            aria-label="ავტომატური განახლება"
            checked={choice.bump !== "none"}
            onChange={(e) => set({ bump: e.target.checked ? "once" : "none" })}
            className="mt-0.5 h-4 w-4 accent-[var(--color-primary)]"
          />
          <span className="flex-1">
            <span className="font-medium">ავტომატური განახლება</span>
            <span className="ml-1 text-muted-foreground">{gel(prices?.bump)} / ჯერზე</span>
            {choice.bump !== "none" && (
              <span className="mt-2 flex gap-2">
                {(["once", "daily"] as BumpMode[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={choice.bump === m}
                    onClick={() => set({ bump: m })}
                    className={cn(
                      "rounded-full border px-3 py-1 text-xs transition-colors",
                      choice.bump === m ? "border-primary bg-sage-soft text-foreground" : "border-border text-muted-foreground",
                    )}
                  >
                    {m === "once" ? "ერთჯერადად" : "ყოველდღე"}
                  </button>
                ))}
              </span>
            )}
          </span>
        </div>
      </div>
    </Section>
  );
}

function PriceSummary({ choice, accepted, onAcceptedChange, payMethod, onPayMethodChange }: { choice: PromotionChoice; accepted: boolean; onAcceptedChange: (checked: boolean) => void; payMethod: "balance" | "card"; onPayMethodChange: (m: "balance" | "card") => void }) {
  const { user } = useSession();
  const { data: wallet } = useQuery(myWalletQuery(user?.id ?? null));
  const { data: prices } = useQuery({ queryKey: PRICES_KEY, queryFn: () => getPromotionPrices() });
  const fee = wallet?.nextFee ?? 0;
  const lines = prices ? quoteLines(prices, choice) : [];
  const promoTotal = prices ? quoteTotal(prices, choice) : 0;
  const total = fee + promoTotal;
  const paid = total > 0;
  const { data: mon } = useQuery(myMonetizationQuery(user?.id ?? null));
  const balance = wallet?.balance ?? 0;
  const balanceEnough = paid && balance >= total;
  useEffect(() => { onPayMethodChange(balanceEnough ? "balance" : "card"); }, [balanceEnough, onPayMethodChange]);


  return (
    <Section id="sec-summary" title="ჯამი">
      <dl className="space-y-2 text-sm">
        <div className="flex justify-between gap-4">
          <dt>განცხადების გამოქვეყნება</dt>
          <dd className="font-medium">{fee === 0 ? "უფასო" : formatTetri(fee)}</dd>
        </div>
        {lines.map((l) => (
          <div key={l.label} className="flex justify-between gap-4">
            <dt>
              {l.label} <span className="text-xs text-muted-foreground">{l.detail}</span>
            </dt>
            <dd className="font-medium">{formatTetri(l.tetri)}</dd>
          </div>
        ))}
        <div className="flex justify-between gap-4 border-t border-border pt-3 text-base">
          <dt className="font-semibold">სულ</dt>
          <dd className="font-semibold">{total === 0 ? "უფასო" : formatTetri(total)}</dd>
        </div>
      </dl>
      {mon && mon.quote.method !== "paid" && (
        <p className="mt-3 rounded-xl bg-sage-soft px-4 py-2.5 text-sm text-sage-deep">
          განცხადება: {PUBLICATION_METHOD_LABEL[mon.quote.method]}
          {mon.quote.method === "credit" && ` · დარჩენილი განცხადებები: ${mon.credits}`}
        </p>
      )}
      {paid && (
        <fieldset className="mt-4 space-y-2 text-sm">
          <legend className="mb-1 font-medium">გადახდის მეთოდი</legend>
          <label className={`flex items-center gap-2 ${balanceEnough ? "" : "opacity-50"}`}>
            <input type="radio" name="pay-method" className="accent-primary" disabled={!balanceEnough} checked={payMethod === "balance"} onChange={() => onPayMethodChange("balance")} />
            ბალანსიდან ({formatTetri(balance)}){!balanceEnough && " — არასაკმარისია"}
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="pay-method" className="accent-primary" checked={payMethod === "card"} onChange={() => onPayMethodChange("card")} />
            ბარათით · Flitt-ის სატესტო რეჟიმი
          </label>
          <p className="text-xs text-muted-foreground">ჩამოიჭრება {formatTetri(total)} — მხოლოდ გამოქვეყნების დადასტურების შემდეგ.</p>
        </fieldset>
      )}
      {paid && (
        <div className="mt-4">
          <LegalConsent
            id="listing-legal-consent"
            checked={accepted}
            onChange={onAcceptedChange}
            kind="listing"
            amountTetri={total}
          />
        </div>
      )}
      <p className="mt-2 text-xs text-muted-foreground">პრომო არასავალდებულოა. რედაქტირება უფასოა.</p>
    </Section>
  );
}
