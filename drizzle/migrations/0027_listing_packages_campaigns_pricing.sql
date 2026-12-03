
-- Pricing configuration ---------------------------------------------------
ALTER TABLE public.platform_settings ADD COLUMN IF NOT EXISTS topup_amounts_tetri integer[] NOT NULL DEFAULT '{100,300,500,1000,2000}';
UPDATE public.platform_settings SET listing_fee_tetri = 15, updated_at = now() WHERE id;

ALTER TABLE public.listing_publications ADD COLUMN IF NOT EXISTS source text;
ALTER TABLE public.listing_publications ADD COLUMN IF NOT EXISTS campaign_id uuid;
ALTER TABLE public.listing_publications ADD CONSTRAINT listing_publications_source_check CHECK (source IS NULL OR source IN ('campaign','credit'));

CREATE TABLE public.listing_packages (
  code text PRIMARY KEY,
  credits integer NOT NULL CHECK (credits > 0 AND credits <= 10000),
  tetri integer NOT NULL CHECK (tetri > 0 AND tetri <= 10000000),
  active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.listing_packages TO authenticated;
GRANT ALL ON public.listing_packages TO service_role;
ALTER TABLE public.listing_packages ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Admins read packages" ON public.listing_packages FOR SELECT TO authenticated USING (public.is_admin());
INSERT INTO public.listing_packages(code,credits,tetri,sort_order) VALUES ('pack_10',10,130,1),('pack_50',50,600,2),('pack_100',100,1000,3);

CREATE TABLE public.listing_credit_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  delta integer NOT NULL CHECK (delta <> 0),
  kind text NOT NULL CHECK (kind IN ('purchase','consume','refund_reversal')),
  package_code text,
  payment_id uuid REFERENCES public.payments(id) ON DELETE SET NULL,
  product_id uuid,
  idempotency_key text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX listing_credit_ledger_user_idx ON public.listing_credit_ledger(user_id);
GRANT SELECT ON public.listing_credit_ledger TO authenticated;
GRANT ALL ON public.listing_credit_ledger TO service_role;
ALTER TABLE public.listing_credit_ledger ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Owners read own credits" ON public.listing_credit_ledger FOR SELECT TO authenticated USING (auth.uid() = user_id);
CREATE TRIGGER listing_credit_ledger_immutable BEFORE UPDATE OR DELETE ON public.listing_credit_ledger FOR EACH ROW EXECUTE FUNCTION public.ledger_immutable();

CREATE TABLE public.listing_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL DEFAULT 'განათავსე განცხადებები უფასოდ!',
  description text NOT NULL DEFAULT 'MEORADI-ის გახსნის სპეციალური შეთავაზება — განათავსე შენი ტანსაცმელი უფასოდ და იპოვე ახალი მყიდველები.',
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  active boolean NOT NULL DEFAULT false,
  per_user_limit integer CHECK (per_user_limit IS NULL OR per_user_limit > 0),
  show_banner boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
GRANT SELECT ON public.listing_campaigns TO authenticated;
GRANT ALL ON public.listing_campaigns TO service_role;
ALTER TABLE public.listing_campaigns ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Admins read campaigns" ON public.listing_campaigns FOR SELECT TO authenticated USING (public.is_admin());

-- Payments may now buy packages and balance top-ups (no product).
ALTER TABLE public.payments DROP CONSTRAINT payments_service_check;
ALTER TABLE public.payments ADD CONSTRAINT payments_service_check CHECK (service = ANY (ARRAY['listing','promotion','package','topup']));
ALTER TABLE public.legal_acceptances DROP CONSTRAINT legal_acceptances_context_check;
ALTER TABLE public.legal_acceptances ADD CONSTRAINT legal_acceptances_context_check CHECK (context = ANY (ARRAY['registration','listing','promotion','package','topup']));

-- Helpers -----------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.current_campaign()
RETURNS public.listing_campaigns LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT * FROM public.listing_campaigns WHERE active AND now() >= starts_at AND now() < ends_at ORDER BY starts_at DESC LIMIT 1;
$$;
REVOKE EXECUTE ON FUNCTION public.current_campaign() FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.campaign_banner()
RETURNS TABLE(title text, description text, ends_at timestamptz) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.title, c.description, c.ends_at FROM public.listing_campaigns c
  WHERE c.active AND c.show_banner AND now() >= c.starts_at AND now() < c.ends_at ORDER BY c.starts_at DESC LIMIT 1;
$$;
REVOKE EXECUTE ON FUNCTION public.campaign_banner() FROM public;
GRANT EXECUTE ON FUNCTION public.campaign_banner() TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.listing_credit_balance(_uid uuid)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(SUM(delta),0)::int FROM public.listing_credit_ledger WHERE user_id = _uid;
$$;
REVOKE EXECUTE ON FUNCTION public.listing_credit_balance(uuid) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.my_listing_credits()
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.listing_credit_balance(auth.uid());
$$;
REVOKE EXECUTE ON FUNCTION public.my_listing_credits() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.my_listing_credits() TO authenticated;

CREATE OR REPLACE FUNCTION public.package_list()
RETURNS TABLE(code text, credits integer, tetri integer) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT code, credits, tetri FROM public.listing_packages WHERE active ORDER BY sort_order, credits;
$$;
REVOKE EXECUTE ON FUNCTION public.package_list() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.package_list() TO authenticated;

CREATE OR REPLACE FUNCTION public.topup_amounts()
RETURNS integer[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT topup_amounts_tetri FROM public.platform_settings WHERE id;
$$;
REVOKE EXECUTE ON FUNCTION public.topup_amounts() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.topup_amounts() TO authenticated;

-- Which method the next publication of _uid would use (priority order of the brief).
CREATE OR REPLACE FUNCTION public.publication_method_for(_uid uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE s public.platform_settings; c public.listing_campaigns; used int; credits int;
BEGIN
  SELECT * INTO s FROM public.platform_settings WHERE id;
  c := public.current_campaign();
  IF c.id IS NOT NULL THEN
    SELECT count(*) INTO used FROM public.listing_publications WHERE user_id=_uid AND source='campaign' AND campaign_id=c.id;
    IF c.per_user_limit IS NULL OR used < c.per_user_limit THEN
      RETURN jsonb_build_object('method','campaign','fee',0,'campaign_id',c.id);
    END IF;
  END IF;
  IF s.first_listing_free AND NOT EXISTS (SELECT 1 FROM public.listing_publications WHERE user_id=_uid AND source IS DISTINCT FROM 'campaign') THEN
    RETURN jsonb_build_object('method','free','fee',0);
  END IF;
  IF s.listing_fee_tetri = 0 THEN RETURN jsonb_build_object('method','free','fee',0); END IF;
  credits := public.listing_credit_balance(_uid);
  IF credits > 0 THEN RETURN jsonb_build_object('method','credit','fee',0,'credits',credits); END IF;
  RETURN jsonb_build_object('method','paid','fee',s.listing_fee_tetri);
END $$;
REVOKE EXECUTE ON FUNCTION public.publication_method_for(uuid) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.publication_quote()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.publication_method_for(auth.uid()) || jsonb_build_object('credits', public.listing_credit_balance(auth.uid()), 'standard_fee', (SELECT listing_fee_tetri FROM public.platform_settings WHERE id));
$$;
REVOKE EXECUTE ON FUNCTION public.publication_quote() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.publication_quote() TO authenticated;

CREATE OR REPLACE FUNCTION public.listing_fee_quote()
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT (public.publication_method_for(auth.uid())->>'fee')::int;
$$;

-- Publication -------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.publish_listing(_product_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); bal integer; m jsonb; fee integer;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  IF public.is_suspended(uid) THEN RETURN 'not_found'; END IF;
  PERFORM 1 FROM public.products WHERE id = _product_id AND seller_id = uid FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF EXISTS (SELECT 1 FROM public.listing_moderation WHERE product_id = _product_id) THEN RETURN 'not_found'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.listing_contacts WHERE product_id = _product_id) THEN RETURN 'phone_required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.listing_contacts WHERE product_id = _product_id AND phone ~ '^\+995[2-9][0-9]{8}$') THEN RETURN 'phone_invalid'; END IF;
  -- Serialises every balance/credit decision of this user.
  PERFORM pg_advisory_xact_lock(hashtext('wallet:' || uid::text));

  IF NOT EXISTS (SELECT 1 FROM public.listing_publications WHERE product_id = _product_id) THEN
    m := public.publication_method_for(uid);
    IF m->>'method' = 'campaign' THEN
      INSERT INTO public.listing_publications(product_id,user_id,method,amount_tetri,source,campaign_id) VALUES (_product_id, uid, 'free', 0, 'campaign', (m->>'campaign_id')::uuid);
    ELSIF m->>'method' = 'free' THEN
      INSERT INTO public.listing_publications(product_id,user_id,method,amount_tetri) VALUES (_product_id, uid, 'free', 0);
    ELSIF m->>'method' = 'credit' THEN
      INSERT INTO public.listing_credit_ledger(user_id,delta,kind,product_id,idempotency_key) VALUES (uid,-1,'consume',_product_id,'consume:'||_product_id::text);
      INSERT INTO public.listing_publications(product_id,user_id,method,amount_tetri,source) VALUES (_product_id, uid, 'free', 0, 'credit');
    ELSE
      fee := (m->>'fee')::int;
      IF NOT EXISTS (
        SELECT 1 FROM public.legal_acceptances
        WHERE user_id = uid AND product_id = _product_id AND context = 'listing'
          AND document_key = 'terms' AND document_version = '2026-11-24-draft-1' AND amount_tetri >= fee
      ) THEN RETURN 'consent_required'; END IF;
      SELECT COALESCE(SUM(amount_tetri),0) INTO bal FROM public.wallet_transactions WHERE user_id = uid;
      IF bal < fee THEN RETURN 'insufficient_balance'; END IF;
      INSERT INTO public.wallet_transactions(user_id,kind,amount_tetri,product_id,idempotency_key)
        VALUES (uid,'listing_charge',-fee,_product_id,'listing:' || _product_id::text);
      INSERT INTO public.listing_publications(product_id,user_id,method,amount_tetri) VALUES (_product_id, uid, 'wallet', fee);
    END IF;
  END IF;

  UPDATE public.products SET status = 'active' WHERE id = _product_id;
  RETURN 'published';
END $$;

-- Guard also accepts an atomic balance checkout of the same listing.
CREATE OR REPLACE FUNCTION public.guard_checkout_publication()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c public.listing_checkouts; paid_required boolean;
BEGIN
 IF NEW.status='active' AND OLD.status<>'active' THEN
  SELECT * INTO c FROM public.listing_checkouts WHERE product_id=NEW.id;
  IF FOUND AND NOT c.completed THEN
   paid_required := public.promotion_quote(c.tier,c.days,c.highlight,c.bump)>0 OR c.payment_id IS NOT NULL OR EXISTS(SELECT 1 FROM public.listing_publications WHERE product_id=NEW.id AND amount_tetri>0);
   IF paid_required
      AND current_setting('meoradi.activating_balance',true) IS DISTINCT FROM NEW.id::text
      AND (c.payment_id IS NULL OR current_setting('meoradi.activating_payment',true) IS DISTINCT FROM c.payment_id::text) THEN
     RAISE EXCEPTION 'payment_required';
   END IF;
  END IF;
 END IF;
 RETURN NEW;
END $$;

-- Pay a new listing (and its saved promotion) from the balance, all or nothing.
CREATE OR REPLACE FUNCTION public.publish_checkout_with_balance(_product_id uuid, _consent_key text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); c public.listing_checkouts; fee int; promo int; bal int; res text;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  PERFORM 1 FROM public.products WHERE id=_product_id AND seller_id=uid AND status='draft' FOR UPDATE;
  IF NOT FOUND OR EXISTS(SELECT 1 FROM public.listing_publications WHERE product_id=_product_id) THEN RETURN 'not_found'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('wallet:' || uid::text));
  SELECT * INTO c FROM public.listing_checkouts WHERE product_id=_product_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'invalid'; END IF;
  fee := public.listing_fee_quote(); promo := public.promotion_quote(c.tier,c.days,c.highlight,c.bump);
  IF fee+promo <= 0 THEN RETURN 'free'; END IF;
  SELECT COALESCE(SUM(amount_tetri),0) INTO bal FROM public.wallet_transactions WHERE user_id=uid;
  IF bal < fee+promo THEN RETURN 'insufficient_balance'; END IF;
  UPDATE public.payments SET status='canceled',failure_reason='paid_by_balance',updated_at=now() WHERE id=c.payment_id AND status='pending';
  PERFORM set_config('meoradi.activating_balance',_product_id::text,true);
  res := public.publish_listing(_product_id);
  IF res <> 'published' THEN PERFORM set_config('meoradi.activating_balance','',true); RAISE EXCEPTION 'publication_failed:%', res; END IF;
  IF promo > 0 THEN
    res := public.purchase_promotion(_product_id,c.tier,c.days,c.highlight,c.bump,_consent_key);
    IF res <> 'purchased' THEN RAISE EXCEPTION 'promotion_failed:%', res; END IF;
  END IF;
  UPDATE public.listing_checkouts SET completed=true, payment_id=NULL WHERE product_id=_product_id;
  PERFORM set_config('meoradi.activating_balance','',true);
  RETURN 'published';
END $$;
REVOKE EXECUTE ON FUNCTION public.publish_checkout_with_balance(uuid,text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.publish_checkout_with_balance(uuid,text) TO authenticated;

-- Consent for packages/top-ups (no product).
CREATE OR REPLACE FUNCTION public.record_legal_acceptance(_context text, _context_key text, _product_id uuid DEFAULT NULL::uuid, _amount_tetri integer DEFAULT NULL::integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); document text; documents text[];
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  IF _context_key IS NULL OR length(_context_key) < 8 OR length(_context_key) > 100 THEN RAISE EXCEPTION 'invalid acceptance key'; END IF;
  IF _context = 'registration' THEN
    IF _product_id IS NOT NULL OR _amount_tetri IS NOT NULL THEN RAISE EXCEPTION 'invalid registration acceptance'; END IF;
    documents := ARRAY['terms','privacy','listing_rules'];
  ELSIF _context IN ('listing','promotion') THEN
    IF _product_id IS NULL OR _amount_tetri IS NULL OR _amount_tetri <= 0 THEN RAISE EXCEPTION 'invalid acceptance'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = _product_id AND seller_id = uid) THEN RAISE EXCEPTION 'listing not found'; END IF;
    documents := CASE WHEN _context='listing' THEN ARRAY['terms','listing_rules','refund_policy'] ELSE ARRAY['terms','refund_policy'] END;
  ELSIF _context IN ('package','topup') THEN
    IF _product_id IS NOT NULL OR _amount_tetri IS NULL OR _amount_tetri <= 0 THEN RAISE EXCEPTION 'invalid acceptance'; END IF;
    documents := ARRAY['terms','refund_policy'];
  ELSE
    RAISE EXCEPTION 'invalid acceptance context';
  END IF;
  FOREACH document IN ARRAY documents LOOP
    INSERT INTO public.legal_acceptances(user_id, document_key, document_version, context, context_key, product_id, amount_tetri)
    VALUES (uid, document, '2026-11-24-draft-1', _context, _context_key, _product_id, _amount_tetri)
    ON CONFLICT (user_id, document_key, context, context_key) DO NOTHING;
  END LOOP;
END $$;

-- Package and top-up orders --------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_wallet_order(_service text, _package text, _amount integer, _consent_key text, _environment text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); amount int; prm jsonb; pk public.listing_packages; pid uuid;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  IF _environment IS DISTINCT FROM 'sandbox' THEN RETURN jsonb_build_object('error','disabled'); END IF;
  IF public.is_suspended(uid) THEN RETURN jsonb_build_object('error','not_found'); END IF;
  IF _consent_key IS NULL OR length(_consent_key)<8 OR length(_consent_key)>100 THEN RETURN jsonb_build_object('error','invalid'); END IF;
  IF _service = 'package' THEN
    SELECT * INTO pk FROM public.listing_packages WHERE code=_package AND active;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','invalid'); END IF;
    amount := pk.tetri; prm := jsonb_build_object('package',pk.code,'credits',pk.credits);
  ELSIF _service = 'topup' THEN
    IF _amount IS NULL OR _amount < 100 OR _amount > 50000 THEN RETURN jsonb_build_object('error','amount'); END IF;
    amount := _amount; prm := '{}'::jsonb;
  ELSE RETURN jsonb_build_object('error','invalid'); END IF;
  IF NOT EXISTS(SELECT 1 FROM public.legal_acceptances WHERE user_id=uid AND context=_service AND context_key=_consent_key AND document_key='terms' AND document_version='2026-11-24-draft-1' AND amount_tetri=amount) THEN
    RETURN jsonb_build_object('error','consent_required'); END IF;
  INSERT INTO public.payments(user_id,purpose,product_id,amount_tetri,status,provider,service,service_params,consent_key,currency,environment)
  VALUES(uid,'topup',NULL,amount,'pending','flitt',_service,prm,_consent_key,'GEL',_environment) RETURNING id INTO pid;
  INSERT INTO public.payment_events(payment_id,source,outcome,details) VALUES(pid,'create','created',jsonb_build_object('amount',amount,'service',_service));
  RETURN jsonb_build_object('id',pid,'amount',amount);
END $$;
REVOKE EXECUTE ON FUNCTION public.create_wallet_order(text,text,integer,text,text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.create_wallet_order(text,text,integer,text,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.complete_payment_order(_payment_id uuid, _order_status text, _amount integer, _currency text, _provider_payment_id text, _source text, _details jsonb)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE p public.payments; res text; prm jsonb; c public.listing_checkouts; previous_sub text:=current_setting('request.jwt.claim.sub',true); previous_claims text:=current_setting('request.jwt.claims',true);
BEGIN
 SELECT * INTO p FROM public.payments WHERE id=_payment_id;
 IF NOT FOUND THEN RETURN 'unknown_order'; END IF;
 IF p.product_id IS NOT NULL THEN PERFORM 1 FROM public.products WHERE id=p.product_id FOR UPDATE; END IF;
 SELECT * INTO p FROM public.payments WHERE id=_payment_id FOR UPDATE;
 IF p.status='paid' THEN
  INSERT INTO public.payment_events(payment_id,source,signature_valid,order_status,outcome,details) VALUES(p.id,_source,true,_order_status,'duplicate',_details); RETURN 'duplicate';
 END IF;
 IF _order_status='approved' THEN
  IF _amount IS DISTINCT FROM p.amount_tetri OR _currency IS DISTINCT FROM p.currency OR p.environment<>'sandbox' THEN
   UPDATE public.payments SET status='failed',failure_reason='amount_mismatch',provider_payment_id=_provider_payment_id,updated_at=now() WHERE id=p.id;
   INSERT INTO public.payment_events(payment_id,source,signature_valid,order_status,outcome,details) VALUES(p.id,_source,true,_order_status,'amount_mismatch',_details); RETURN 'amount_mismatch';
  END IF;
  UPDATE public.payments SET status='paid',provider_payment_id=_provider_payment_id,confirmed_at=now(),updated_at=now(),failure_reason=NULL WHERE id=p.id;
  IF p.service='package' THEN
   PERFORM pg_advisory_xact_lock(hashtext('wallet:'||p.user_id::text));
   INSERT INTO public.listing_credit_ledger(user_id,delta,kind,package_code,payment_id,idempotency_key)
     VALUES(p.user_id,(p.service_params->>'credits')::int,'purchase',p.service_params->>'package',p.id,'pkg:'||p.id::text)
     ON CONFLICT (idempotency_key) DO NOTHING;
   res:='credited';
  ELSE
   INSERT INTO public.wallet_transactions(user_id,kind,amount_tetri,product_id,payment_id,idempotency_key) VALUES(p.user_id,'topup',p.amount_tetri,p.product_id,p.id,'flitt:'||p.id::text);
   IF p.service='topup' THEN res:='topped_up';
   ELSE
    PERFORM set_config('request.jwt.claim.sub',p.user_id::text,true);
    PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',p.user_id,'role','authenticated')::text,true);
    BEGIN
     prm:=p.service_params;
     IF p.service='listing' AND COALESCE((prm->>'combined')::boolean,false) THEN
      SELECT * INTO c FROM public.listing_checkouts WHERE product_id=p.product_id FOR UPDATE;
      IF NOT FOUND OR c.payment_id IS DISTINCT FROM p.id OR c.completed OR EXISTS(SELECT 1 FROM public.listing_publications WHERE product_id=p.product_id) THEN RAISE EXCEPTION 'superseded'; END IF;
      IF public.listing_fee_quote() IS DISTINCT FROM (prm->>'listing_fee')::int OR public.promotion_quote(c.tier,c.days,c.highlight,c.bump) IS DISTINCT FROM (prm->>'promotion_amount')::int THEN RAISE EXCEPTION 'price_changed'; END IF;
      PERFORM set_config('meoradi.activating_payment',p.id::text,true);
      res:=public.publish_listing(p.product_id);
      IF res<>'published' THEN RAISE EXCEPTION 'publication_failed'; END IF;
      IF (prm->>'promotion_amount')::int>0 THEN
       res:=public.purchase_promotion(p.product_id,c.tier,c.days,c.highlight,c.bump,p.consent_key);
       IF res<>'purchased' THEN RAISE EXCEPTION 'promotion_failed'; END IF;
      END IF;
      UPDATE public.listing_checkouts SET completed=true WHERE product_id=p.product_id;
      res:='published';
     ELSIF p.service='listing' THEN res:=public.publish_listing(p.product_id);
     ELSE res:=public.purchase_promotion(p.product_id,prm->>'tier',(prm->>'days')::int,(prm->>'highlight')::boolean,prm->>'bump',p.consent_key);
     END IF;
    EXCEPTION WHEN OTHERS THEN res:='activation_error';
    END;
    PERFORM set_config('meoradi.activating_payment','',true);
    PERFORM set_config('request.jwt.claim.sub',COALESCE(previous_sub,''),true);
    PERFORM set_config('request.jwt.claims',COALESCE(previous_claims,''),true);
   END IF;
  END IF;
  UPDATE public.payments SET activation_result=res WHERE id=p.id;
  INSERT INTO public.payment_events(payment_id,source,signature_valid,order_status,outcome,details) VALUES(p.id,_source,true,_order_status,'paid:'||res,_details);
  RETURN CASE WHEN res IN ('published','purchased','credited','topped_up') THEN 'activated' ELSE 'paid_not_activated' END;
 ELSIF _order_status IN ('declined','expired','reversed') THEN
  IF p.status='pending' THEN UPDATE public.payments SET status=CASE WHEN _order_status='expired' THEN 'canceled'::public.payment_status ELSE 'failed'::public.payment_status END,failure_reason=_order_status,provider_payment_id=COALESCE(_provider_payment_id,provider_payment_id),updated_at=now() WHERE id=p.id; END IF;
  INSERT INTO public.payment_events(payment_id,source,signature_valid,order_status,outcome,details) VALUES(p.id,_source,true,_order_status,'not_paid',_details); RETURN 'not_paid';
 END IF;
 INSERT INTO public.payment_events(payment_id,source,signature_valid,order_status,outcome,details) VALUES(p.id,_source,true,_order_status,'pending',_details); RETURN 'pending';
END $$;

-- Admin ------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_monetization()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.require_admin();
  RETURN jsonb_build_object(
    'settings', (SELECT jsonb_build_object('listing_fee_tetri',listing_fee_tetri,'first_listing_free',first_listing_free,'topup_amounts_tetri',to_jsonb(topup_amounts_tetri)) FROM public.platform_settings WHERE id),
    'packages', (SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.sort_order),'[]') FROM public.listing_packages p),
    'prices', (SELECT COALESCE(jsonb_object_agg(code,tetri),'{}') FROM public.promotion_prices),
    'campaigns', (SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY c.starts_at DESC),'[]') FROM public.listing_campaigns c),
    'server_now', now()
  );
END $$;
REVOKE EXECUTE ON FUNCTION public.admin_monetization() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.admin_monetization() TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_update_monetization(_fee integer, _first_free boolean, _topups integer[], _packages jsonb, _prices jsonb)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE aid uuid := public.require_admin(); s public.platform_settings; item jsonb; old public.listing_packages; k text; v int; oldv int;
BEGIN
  SELECT * INTO s FROM public.platform_settings WHERE id FOR UPDATE;
  IF _fee IS NULL OR _fee < 0 OR _fee > 100000 OR _first_free IS NULL THEN RETURN 'invalid'; END IF;
  IF _topups IS NULL OR cardinality(_topups) < 1 OR cardinality(_topups) > 8 OR EXISTS (SELECT 1 FROM unnest(_topups) t WHERE t < 100 OR t > 50000) THEN RETURN 'invalid'; END IF;
  IF s.listing_fee_tetri <> _fee THEN
    INSERT INTO public.admin_audit_log(admin_id,action,target_type,target_id,meta) VALUES (aid,'pricing.listing_fee','pricing','listing_fee',jsonb_build_object('before',s.listing_fee_tetri,'after',_fee));
  END IF;
  IF s.first_listing_free <> _first_free THEN
    INSERT INTO public.admin_audit_log(admin_id,action,target_type,target_id,meta) VALUES (aid,'pricing.first_free','pricing','first_listing_free',jsonb_build_object('before',s.first_listing_free,'after',_first_free));
  END IF;
  IF s.topup_amounts_tetri IS DISTINCT FROM _topups THEN
    INSERT INTO public.admin_audit_log(admin_id,action,target_type,target_id,meta) VALUES (aid,'pricing.topups','pricing','topup_amounts',jsonb_build_object('before',to_jsonb(s.topup_amounts_tetri),'after',to_jsonb(_topups)));
  END IF;
  UPDATE public.platform_settings SET listing_fee_tetri=_fee, first_listing_free=_first_free, topup_amounts_tetri=_topups, updated_at=now() WHERE id;

  FOR item IN SELECT * FROM jsonb_array_elements(COALESCE(_packages,'[]')) LOOP
    IF (item->>'credits')::int NOT BETWEEN 1 AND 10000 OR (item->>'tetri')::int NOT BETWEEN 1 AND 10000000 THEN RAISE EXCEPTION 'invalid package'; END IF;
    SELECT * INTO old FROM public.listing_packages WHERE code = item->>'code' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'unknown package'; END IF;
    IF old.credits <> (item->>'credits')::int OR old.tetri <> (item->>'tetri')::int OR old.active <> (item->>'active')::boolean THEN
      UPDATE public.listing_packages SET credits=(item->>'credits')::int, tetri=(item->>'tetri')::int, active=(item->>'active')::boolean, updated_at=now() WHERE code=old.code;
      INSERT INTO public.admin_audit_log(admin_id,action,target_type,target_id,meta) VALUES (aid,'pricing.package','package',old.code,
        jsonb_build_object('before',jsonb_build_object('credits',old.credits,'tetri',old.tetri,'active',old.active),'after',item - 'code'));
    END IF;
  END LOOP;

  FOR k, v IN SELECT key, (value)::int FROM jsonb_each_text(COALESCE(_prices,'{}')) LOOP
    IF k NOT IN ('vip','vip_plus','super_vip','highlight','bump') OR v < 0 OR v > 1000000 THEN RAISE EXCEPTION 'invalid price'; END IF;
    SELECT tetri INTO oldv FROM public.promotion_prices WHERE code=k;
    IF oldv IS DISTINCT FROM v THEN
      UPDATE public.promotion_prices SET tetri=v, updated_at=now() WHERE code=k;
      INSERT INTO public.admin_audit_log(admin_id,action,target_type,target_id,meta) VALUES (aid,'pricing.promotion','promotion_price',k,jsonb_build_object('before',oldv,'after',v));
    END IF;
  END LOOP;
  RETURN 'ok';
END $$;
REVOKE EXECUTE ON FUNCTION public.admin_update_monetization(integer,boolean,integer[],jsonb,jsonb) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_monetization(integer,boolean,integer[],jsonb,jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_save_campaign(_id uuid, _title text, _description text, _starts timestamptz, _ends timestamptz, _active boolean, _limit integer, _banner boolean)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE aid uuid := public.require_admin(); before jsonb; cid uuid;
BEGIN
  IF _starts IS NULL OR _ends IS NULL OR _ends <= _starts OR coalesce(length(trim(_title)),0) = 0 OR (_limit IS NOT NULL AND _limit < 1) THEN RAISE EXCEPTION 'invalid campaign'; END IF;
  IF _id IS NULL THEN
    INSERT INTO public.listing_campaigns(title,description,starts_at,ends_at,active,per_user_limit,show_banner)
    VALUES (left(_title,120), left(coalesce(_description,''),500), _starts, _ends, coalesce(_active,false), _limit, coalesce(_banner,true)) RETURNING id INTO cid;
  ELSE
    SELECT to_jsonb(c) INTO before FROM public.listing_campaigns c WHERE id=_id FOR UPDATE;
    IF before IS NULL THEN RAISE EXCEPTION 'unknown campaign'; END IF;
    UPDATE public.listing_campaigns SET title=left(_title,120), description=left(coalesce(_description,''),500), starts_at=_starts, ends_at=_ends,
      active=coalesce(_active,false), per_user_limit=_limit, show_banner=coalesce(_banner,true), updated_at=now() WHERE id=_id;
    cid := _id;
  END IF;
  INSERT INTO public.admin_audit_log(admin_id,action,target_type,target_id,meta)
  VALUES (aid,'pricing.campaign','campaign',cid::text,jsonb_build_object('before',before,'after',(SELECT to_jsonb(c) FROM public.listing_campaigns c WHERE id=cid)));
  RETURN cid;
END $$;
REVOKE EXECUTE ON FUNCTION public.admin_save_campaign(uuid,text,text,timestamptz,timestamptz,boolean,integer,boolean) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.admin_save_campaign(uuid,text,text,timestamptz,timestamptz,boolean,integer,boolean) TO authenticated;

-- Analytics: cash vs recognised service revenue vs prepaid liabilities, no double counting.
CREATE OR REPLACE FUNCTION public.admin_monetization_stats(_from timestamptz, _to timestamptz, _include_sandbox boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE r jsonb;
BEGIN
  PERFORM public.require_admin();
  WITH envs AS (SELECT CASE WHEN _include_sandbox THEN ARRAY['live','sandbox'] ELSE ARRAY['live'] END e),
  pay AS (SELECT * FROM public.payments, envs WHERE environment = ANY(envs.e) AND created_at >= _from AND created_at < _to),
  -- users whose balance was funded by sandbox card payments are test users
  test_users AS (SELECT DISTINCT w.user_id FROM public.wallet_transactions w JOIN public.payments p ON p.id=w.payment_id WHERE p.environment='sandbox'),
  pubs AS (SELECT * FROM public.listing_publications WHERE created_at >= _from AND created_at < _to AND method <> 'legacy'
           AND (_include_sandbox OR user_id NOT IN (SELECT user_id FROM test_users))),
  charges AS (SELECT * FROM public.wallet_transactions WHERE created_at >= _from AND created_at < _to AND kind IN ('listing_charge','promotion_charge','refund')
           AND (_include_sandbox OR user_id NOT IN (SELECT user_id FROM test_users))),
  promos AS (SELECT * FROM public.listing_promotions WHERE created_at >= _from AND created_at < _to
           AND (_include_sandbox OR user_id NOT IN (SELECT user_id FROM test_users))),
  credits AS (SELECT l.* FROM public.listing_credit_ledger l LEFT JOIN public.payments p ON p.id=l.payment_id
           WHERE l.created_at >= _from AND l.created_at < _to AND (_include_sandbox OR l.user_id NOT IN (SELECT user_id FROM test_users)) AND (p.id IS NULL OR _include_sandbox OR p.environment='live'))
  SELECT jsonb_build_object(
    'published_total', (SELECT count(*) FROM pubs),
    'published_free', (SELECT count(*) FROM pubs WHERE method='free' AND source IS NULL),
    'published_campaign', (SELECT count(*) FROM pubs WHERE source='campaign'),
    'published_credit', (SELECT count(*) FROM pubs WHERE source='credit'),
    'published_paid', (SELECT count(*) FROM pubs WHERE amount_tetri > 0),
    'package_purchases', (SELECT count(*) FROM pay WHERE service='package' AND status='paid'),
    'credits_purchased', (SELECT COALESCE(sum(delta),0) FROM credits WHERE kind='purchase'),
    'credits_consumed', (SELECT COALESCE(-sum(delta),0) FROM credits WHERE kind='consume'),
    'credits_remaining', (SELECT COALESCE(sum(delta),0) FROM public.listing_credit_ledger WHERE _include_sandbox OR user_id NOT IN (SELECT user_id FROM test_users)),
    'cash_received_tetri', (SELECT COALESCE(sum(amount_tetri),0) FROM pay WHERE status='paid'),
    'cash_topups_tetri', (SELECT COALESCE(sum(amount_tetri),0) FROM pay WHERE status='paid' AND service='topup'),
    'refunds_tetri', (SELECT COALESCE(sum(refunded_tetri),0) FROM pay),
    'refunded_count', (SELECT count(*) FROM pay WHERE refunded_tetri > 0),
    'revenue_listing_tetri', (SELECT COALESCE(-sum(amount_tetri),0) FROM charges WHERE kind='listing_charge'),
    'revenue_package_tetri', (SELECT COALESCE(sum(amount_tetri),0) FROM pay WHERE status='paid' AND service='package'),
    'revenue_vip_tetri', (SELECT COALESCE(sum(amount_tetri),0) FROM promos WHERE tier='vip'),
    'revenue_vip_plus_tetri', (SELECT COALESCE(sum(amount_tetri),0) FROM promos WHERE tier='vip_plus'),
    'revenue_super_vip_tetri', (SELECT COALESCE(sum(amount_tetri),0) FROM promos WHERE tier='super_vip'),
    'revenue_extras_tetri', (SELECT COALESCE(sum(amount_tetri),0) FROM promos WHERE tier IS NULL),
    'unused_balance_tetri', (SELECT COALESCE(sum(amount_tetri),0) FROM public.wallet_transactions WHERE _include_sandbox OR user_id NOT IN (SELECT user_id FROM test_users)),
    'payments_paid', (SELECT count(*) FROM pay WHERE status='paid'),
    'payments_failed', (SELECT count(*) FROM pay WHERE status='failed'),
    'payments_canceled', (SELECT count(*) FROM pay WHERE status='canceled'),
    'drafts_created', (SELECT count(*) FROM public.products pr WHERE pr.created_at >= _from AND pr.created_at < _to AND (_include_sandbox OR pr.seller_id NOT IN (SELECT user_id FROM test_users))),
    'drafts_published', (SELECT count(*) FROM public.products pr WHERE pr.created_at >= _from AND pr.created_at < _to AND EXISTS (SELECT 1 FROM public.listing_publications lp WHERE lp.product_id=pr.id) AND (_include_sandbox OR pr.seller_id NOT IN (SELECT user_id FROM test_users))),
    'active_sellers', (SELECT count(DISTINCT user_id) FROM pubs),
    'returning_sellers', (SELECT count(DISTINCT p.user_id) FROM pubs p WHERE EXISTS (SELECT 1 FROM public.listing_publications o WHERE o.user_id=p.user_id AND o.created_at < p.created_at)),
    'promoted_published', (SELECT count(DISTINCT p.product_id) FROM pubs p WHERE EXISTS (SELECT 1 FROM public.listing_promotions lp WHERE lp.product_id=p.product_id))
  ) INTO r;
  RETURN r;
END $$;
REVOKE EXECUTE ON FUNCTION public.admin_monetization_stats(timestamptz,timestamptz,boolean) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.admin_monetization_stats(timestamptz,timestamptz,boolean) TO authenticated;
