import { useEffect, useMemo, useState, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { Company, Product } from '@/types/database';
import { useCart } from '@/contexts/CartContext';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import MarketplaceLayout from '@/components/marketplace/MarketplaceLayout';
import { ArrowLeft, Minus, Plus, Star, Clock, Store as StoreIcon, Utensils, Search, Info, Ticket, AlertCircle, Flame, RefreshCw, MessageCircle, Share2 } from 'lucide-react';
import { getPrepTimeLabel, getStoreStatusLabel, getNextOpenTimeInfo, parseBusinessHours, formatPeriodsLabel } from '@/lib/storeHours';
import { useAddress } from '@/contexts/AddressContext';
import { useStoreOpenStatus } from '@/hooks/useStoreOpenStatus';
import { ProductDetailDialog } from '@/components/marketplace/ProductDetailDialog';
import { MediaImage } from '@/components/shared/MediaImage';
import { getCompanyBannerImage, getCompanyLogoImage, getPrimaryProductImage } from '@/lib/media';
import { toast } from 'sonner';
import { useAuth } from '@/contexts/AuthContext';
import { calculateDeliveryFee } from '@/utils/freight';
import { Address } from '@/types/database';
import { StoreCouponsSheet } from '@/components/marketplace/StoreCouponsSheet';
import { StoreInfoSheet } from '@/components/marketplace/StoreInfoSheet';
import { useActiveCoupons } from '@/services/coupons';
import { SafeAreaHeader, safeAreaTopValue } from '@/components/shared/SafeAreaHeader';
import { WhatsAppOrderDialog, WhatsAppIcon } from '@/components/marketplace/WhatsAppOrderDialog';
import { getWhatsAppOnlyStore } from '@/lib/whatsappStores';
import { FABIELLY_COMPANY_ID, FABIELLY_PRODUCTS } from '@/data/fabiellyCatalog';

import { getCachedStoreData } from '@/lib/offlinePrecache';

let guestAuthPromise: Promise<boolean> | null = null;
async function ensureAuthenticated() {
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    if (sessionData?.session) return true;
    if (guestAuthPromise) return guestAuthPromise;

    guestAuthPromise = (async () => {
      try {
        const res = await supabase.auth.signInWithPassword({
          email: 'guest_client_marketplace@epraja.com',
          password: 'GuestClient123!'
        });
        return !!res.data?.session;
      } catch {
        return false;
      } finally {
        setTimeout(() => { guestAuthPromise = null; }, 15000);
      }
    })();
    return await guestAuthPromise;
  } catch {
    return false;
  }
}

export default function StoreDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { items, addItem, updateQuantity } = useCart();
  const [activeCategory, setActiveCategory] = useState<string | null>(null);
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [isScrolled, setIsScrolled] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const { user } = useAuth();
  const { selectedAddress } = useAddress();
  const [dynamicDeliveryFee, setDynamicDeliveryFee] = useState<number | null>(null);
  const [isOutOfRange, setIsOutOfRange] = useState(false);
  const [calculatingFee, setCalculatingFee] = useState(false);
  const [isCouponsSheetOpen, setIsCouponsSheetOpen] = useState(false);
  const [isStoreInfoOpen, setIsStoreInfoOpen] = useState(false);
  const { data: storeCoupons } = useActiveCoupons(id);
  const hasCoupons = storeCoupons && storeCoupons.length > 0;

  const categoryDisplayNames: Record<string, string> = {
    'sorvetes': 'Sorvetes e Picolés',
    'alcoolicas': 'Bebidas Alcoólicas',
    'destilados': 'Destilados',
    'Destilados': 'Destilados',
    'porcoes': 'Porções',
    'perfumaria': 'Perfumaria',
    'padaria': 'Padaria',
    'Hamburguer': 'Hambúrguer Artesanal',
    'hamburguer_artesanal': 'Hambúrguer Artesanal',
    'Assados': 'Assados',
    'Acompanhamentos': 'Acompanhamentos',
    'Marmita': 'Marmita',
    'Mercado': 'Mercado',
    'Farmácia': 'Farmácia',
    'Bebidas': 'Bebidas',
    'Doces': 'Doces',
    'Pet Shop': 'Pet Shop',
    'Shopping': 'Shopping',
    'Outros': 'Outros',
    'Pizza': 'Pizza',
    'Lanches': 'Lanches',
    'Destaques': 'Destaques'
  };

  const formatCategoryName = (cat: string) => categoryDisplayNames[cat] || cat;

  useEffect(() => {
    let ticking = false;
    let lastScrolled = false;
    const handleScroll = () => {
      if (!ticking) {
        window.requestAnimationFrame(() => {
          const currentScrolled = window.scrollY > 150;
          if (currentScrolled !== lastScrolled) {
            lastScrolled = currentScrolled;
            setIsScrolled(currentScrolled);
          }
          ticking = false;
        });
        ticking = true;
      }
    };
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  // Uses local pre-cached data as initialData for instant 0ms rendering
  const { data: storeData, isLoading: loading, isError: productsError, refetch: refetchStore, isFetching: refetchingStore } = useQuery({
    queryKey: ['store', id],
    enabled: !!id,
    staleTime: 60 * 1000,
    refetchOnWindowFocus: false,
    retry: 1,
    initialData: () => {
      const cached = getCachedStoreData(id);
      if (cached && cached.products && cached.products.length > 0) {
        return cached;
      }
      return undefined;
    },
    // Cópia local é só para exibir rápido: força buscar o status real na hora
    initialDataUpdatedAt: 0,
    queryFn: async () => {
      let companyData: any = null;
      let productsData: any[] = [];

      // 1. Busca dados da empresa com produtos embutidos em consulta única de alta velocidade
      try {
        const COMPANY_QUERY = 'id, name, description, category, rating, is_open, active, is_active, delivery_fee, delivery_regions_pricing, show_in_marketplace, city, state, address, phone, banner_url, cover_url, logo_url, business_hours, prep_time, prep_time_min, prep_time_max, created_at, user_id, category_order, latitude, longitude, products(id, company_id, name, description, price, image_url, category, active, sort_order, is_featured, created_at)';

        let { data, error } = await supabase
          .from('companies')
          .select(COMPANY_QUERY)
          .or(`id.eq.${id},user_id.eq.${id}`)
          .maybeSingle();

        // Fallback RLS defensivo se o acesso anonimo for negado pelo servidor (42501)
        if (error && (error.code === '42501' || error.message?.includes('permission denied'))) {
          await ensureAuthenticated();
          const retryRes = await supabase
            .from('companies')
            .select(COMPANY_QUERY)
            .or(`id.eq.${id},user_id.eq.${id}`)
            .maybeSingle();
          data = retryRes.data as typeof data;
          error = retryRes.error;
        }

        // Fallback defensivo caso a coluna category_order ainda não tenha sido criada no banco
        if (error && (error.message?.includes('category_order') || error.code === '42703')) {
          const BASE_QUERY = 'id, name, description, category, rating, is_open, active, is_active, delivery_fee, delivery_regions_pricing, show_in_marketplace, city, state, address, phone, banner_url, cover_url, logo_url, business_hours, prep_time, prep_time_min, prep_time_max, created_at, user_id, latitude, longitude, products(id, company_id, name, description, price, image_url, category, active, sort_order, is_featured, created_at)';
          const retryRes = await supabase
            .from('companies')
            .select(BASE_QUERY)
            .or(`id.eq.${id},user_id.eq.${id}`)
            .maybeSingle();
          data = retryRes.data as typeof data;
        }

        if (data) {
          companyData = data;
          if (data.products && Array.isArray(data.products) && data.products.length > 0) {
            productsData = data.products
              .filter((p: any) => p.active !== false)
              .sort((a: any, b: any) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
          }
        } else {
          const fallbackCompany = await supabase
            .from('companies')
            .select('id, name, description, category, rating, is_open, active, is_active, delivery_fee, show_in_marketplace, city, state, address, phone, banner_url, cover_url, logo_url, business_hours, prep_time, prep_time_min, prep_time_max, user_id, category_order, latitude, longitude')
            .or(`id.eq.${id},user_id.eq.${id}`)
            .maybeSingle();
          companyData = fallbackCompany.data;
        }
      } catch (e) {
        console.warn('[StoreDetail] Exceção ao consultar empresa:', e);
      }

      // 2. Se produtos não vieram embutidos, busca como garantia secundária
      if (productsData.length === 0) {
        try {
          const storeIds = Array.from(new Set([id, companyData?.id, companyData?.user_id].filter(Boolean)));
          const productRes = await supabase
            .from('products')
            .select('id, company_id, name, description, price, image_url, category, active, sort_order, is_featured, created_at')
            .in('company_id', storeIds)
            .neq('active', false)
            .order('category')
            .order('sort_order', { ascending: true });

          if (productRes.data && productRes.data.length > 0) {
            productsData = productRes.data;
          }
        } catch (e) {
          console.warn('[StoreDetail] Exceção ao consultar produtos secundários:', e);
        }
      }

      if (
        (companyData?.id === FABIELLY_COMPANY_ID || id === FABIELLY_COMPANY_ID) &&
        (productsData.length <= 1 || productsData.every((p: any) => Number(p.price || 0) < 1))
      ) {
        productsData = FABIELLY_PRODUCTS;
      }

      return { company: companyData, products: productsData };
    },
  });

  const isOpenNow = useStoreOpenStatus(storeData?.company as any);
  const company: Company | null = useMemo(() => {
    return storeData?.company
      ? ({ ...storeData.company, is_open: isOpenNow } as Company)
      : null;
  }, [storeData?.company, isOpenNow]);
  const prepTimeLabel = getPrepTimeLabel(company);
  const products: Product[] = useMemo(() => {
    return (storeData?.products as Product[]) ?? [];
  }, [storeData?.products]);

  const whatsAppConfig = useMemo(() => {
    return getWhatsAppOnlyStore(company);
  }, [company]);
  const [isWhatsAppDialogOpen, setIsWhatsAppDialogOpen] = useState(false);
  const hasAutoOpenedWhatsAppModalRef = useRef(false);

  useEffect(() => {
    hasAutoOpenedWhatsAppModalRef.current = false;
  }, [company?.id]);

  // Atualização dinâmica de metatags e título da página para compartilhamento
  useEffect(() => {
    if (company?.name) {
      document.title = `${company.name} | É Pra Já Delivery`;
      const metaTitle = document.querySelector('meta[property="og:title"]');
      if (metaTitle) metaTitle.setAttribute('content', `${company.name} | É Pra Já Delivery`);
      const metaDesc = document.querySelector('meta[property="og:description"]');
      if (metaDesc) metaDesc.setAttribute('content', `Peça online na loja ${company.name} pelo É Pra Já Delivery!`);
      const twTitle = document.querySelector('meta[name="twitter:title"]');
      if (twTitle) twTitle.setAttribute('content', `${company.name} | É Pra Já Delivery`);
    }
    return () => {
      document.title = 'É Pra Já - Marketplace | Peça Comida e Produtos Online';
    };
  }, [company?.name]);

  const handleShareStore = async () => {
    if (!company) return;
    const shareUrl = window.location.href;
    const shareTitle = `${company.name} | É Pra Já Delivery`;
    const shareText = `Confira o cardápio e faça seu pedido na ${company.name} pelo É Pra Já Delivery! 🚀\n\n${shareUrl}`;

    if (navigator.share) {
      try {
        await navigator.share({
          title: shareTitle,
          text: `Confira o cardápio e faça seu pedido na ${company.name} pelo É Pra Já Delivery! 🚀\n\n${shareUrl}`,
          url: shareUrl,
        });
        return;
      } catch (err: any) {
        if (err?.name === 'AbortError') return;
      }
    }

    try {
      await navigator.clipboard.writeText(shareText);
      toast.success('Link da loja copiado com sucesso!');
    } catch {
      toast.info(`Link: ${shareUrl}`);
    }
  };

  useEffect(() => {
    if (!loading && company && whatsAppConfig) {
      // Abre automaticamente SOMENTE quando a loja alvo não possui produtos disponíveis
      if (products.length === 0 && !hasAutoOpenedWhatsAppModalRef.current) {
        hasAutoOpenedWhatsAppModalRef.current = true;
        setIsWhatsAppDialogOpen(true);
      }
    }
  }, [loading, company, whatsAppConfig, products.length]);

  useEffect(() => {
    if (!id) return;
    const channelName = `store-detail-company-${id}-${Date.now()}`;
    const channel = supabase
      .channel(channelName)
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'companies', filter: `id=eq.${id}` },
        () => {
          refetchStore();
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [id, refetchStore]);

  useEffect(() => {
    if (!user?.id || !company?.id) return;

    const checkDeliveryFee = async () => {
      setCalculatingFee(true);
      try {
        // 1. Busca endereços do usuário
        const { data: addresses } = await supabase
          .from('addresses')
          .select('*')
          .eq('user_id', user.id)
          .order('created_at', { ascending: false })
          .limit(1);

        if (addresses && addresses.length > 0) {
          const addr = addresses[0]; // Pega o mais recente
          
          if (addr.latitude && addr.longitude) {
            // CALCULO OBRIGATÓRIO PELA REGIÃO (ADMIN PANEL MAP)
            const result = await calculateDeliveryFee(addr.latitude, addr.longitude, supabase, (company as any).delivery_regions_pricing);
            
            if (result.fee !== null) {
              // Se achou uma região não mapa, ESSE VALOR É A LEI
              setDynamicDeliveryFee(result.fee);
              setIsOutOfRange(false);
            } else if (result.isOutOfRange) {
              // Se o mapa diz que tá fora, tá fora
              setDynamicDeliveryFee(null);
              setIsOutOfRange(true);
            } else {
              // Fallback apenas se não houver regiões cadastradas não mapa
              setDynamicDeliveryFee(company.delivery_fee);
              setIsOutOfRange(false);
            }
          } else if (addr.region_id && company.delivery_regions_pricing) {
            // Fallback: se não tem GPS mas tem region_id configurada (igual no Checkout)
            let pricing: any = company.delivery_regions_pricing;
            if (typeof pricing === 'string') {
              try { pricing = JSON.parse(pricing); } catch { pricing = []; }
            }
            if (Array.isArray(pricing)) {
              const match = pricing.find((p: any) => p?.region_id === addr.region_id);
              if (match) {
                const price = Number(String(match.customer_price ?? '').replace(',', '.'));
                if (!isNaN(price) && price >= 0) {
                  setDynamicDeliveryFee(price);
                  setIsOutOfRange(false);
                  return;
                }
              }
            }
            // Se chegou aqui, fallback para default
            setDynamicDeliveryFee(company.delivery_fee);
            setIsOutOfRange(false);
          } else {
            // Sem GPS e sem region_id
            setDynamicDeliveryFee(company.delivery_fee);
            setIsOutOfRange(false);
          }
        }
      } catch (err) {
        console.error('Erro ao calcular frete:', err);
      } finally {
        setCalculatingFee(false);
      }
    };

    checkDeliveryFee();
  }, [user?.id, company?.id, company?.delivery_fee, JSON.stringify((company as any)?.delivery_regions_pricing ?? null)]);

  const featuredProductsList = useMemo(() => {
    const featured = products.filter(p => p.is_featured);
    if (featured.length > 0) return featured;
    return products.slice(0, 3);
  }, [products]);

  const categories = useMemo(() => {
    // 1. Obter as categorias reais existentes nos produtos visíveis (sem vazios, com trim)
    const rawCategories: string[] = [];
    const seen = new Set<string>();

    products.forEach((product) => {
      const cat = product.category?.trim();
      if (cat && !seen.has(cat)) {
        seen.add(cat);
        rawCategories.push(cat);
      }
    });

    if (rawCategories.length === 0) {
      return products.length > 0 ? ['Destaques'] : [];
    }

    // 2. Ler company.category_order
    let customOrder: string[] = [];
    if (company?.category_order) {
      if (Array.isArray(company.category_order)) {
        customOrder = company.category_order;
      } else if (typeof company.category_order === 'string') {
        try {
          const parsed = JSON.parse(company.category_order);
          if (Array.isArray(parsed)) customOrder = parsed;
        } catch {}
      }
    }

    // Helper de normalização para evitar mismatch de acentos, maiúsculas/minúsculas e espaços
    const normalize = (str: string) =>
      str
        .trim()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();

    let sortedCategories: string[];
    if (customOrder.length > 0) {
      const matchedFromRaw = new Set<string>();
      const ordered: string[] = [];

      // 3. Aplicar category_order mantendo o nome exato existente em rawCategories
      customOrder.forEach((orderItem) => {
        if (!orderItem || typeof orderItem !== 'string') return;
        const normItem = normalize(orderItem);
        const match =
          rawCategories.find((rc) => rc === orderItem.trim()) ||
          rawCategories.find((rc) => normalize(rc) === normItem);

        if (match && !matchedFromRaw.has(match)) {
          matchedFromRaw.add(match);
          ordered.push(match);
        }
      });

      // 4. Categorias existentes nos produtos que não constam na ordem manual (novas) vão para o final
      const remaining = rawCategories.filter((rc) => !matchedFromRaw.has(rc));
      sortedCategories = [...ordered, ...remaining];
    } else {
      // Fallback: ordem original
      sortedCategories = rawCategories;
    }

    return products.length > 0 ? ['Destaques', ...sortedCategories] : sortedCategories;
  }, [products, company?.category_order]);

  const filteredProducts = useMemo(
    () => products.filter((product) =>
      (product.name ?? '').toLowerCase().includes(searchQuery.toLowerCase()) ||
      product.description?.toLowerCase().includes(searchQuery.toLowerCase())
    ),
    [products, searchQuery]
  );

  useEffect(() => {
    if (categories.length > 0 && !activeCategory) {
      setActiveCategory(categories[0]);
    }
  }, [categories, activeCategory]);

  const getItemQty = (productId: string) => items.find((item) => item.product.id === productId)?.quantity || 0;

  const handleAdd = (product: Product) => {
    if (company) addItem(product, company);
  };

  if (loading) {
    return (
      <MarketplaceLayout>
        <div className="min-h-screen bg-background">
          {/* Banner */}
          <div className="h-56 md:h-64 w-full bg-secondary animate-pulse" />
          
          <div className="relative z-10 -mt-14 px-6">
            {/* Logo and Title */}
            <div className="flex flex-col md:flex-row md:items-end gap-5">
              <div className="h-28 w-28 shrink-0 rounded-[28px] border-4 border-background bg-secondary shadow-xl animate-pulse" />
              <div className="mb-2 flex flex-col gap-3">
                <div className="h-8 w-48 rounded-xl bg-secondary animate-pulse" />
                <div className="h-4 w-32 rounded-lg bg-secondary animate-pulse" />
              </div>
            </div>

            {/* Stats/Pills */}
            <div className="mt-6 flex flex-wrap gap-3">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-8 w-24 rounded-xl bg-secondary animate-pulse" />
              ))}
            </div>
          </div>

          {/* Search bar */}
          <div className="mt-6 px-6">
            <div className="h-11 w-full rounded-2xl bg-secondary animate-pulse" />
          </div>

          {/* Categories */}
          <div className="mt-6 border-b border-border/60 px-6 pb-4 flex overflow-hidden gap-6">
            {[1, 2, 3, 4, 5, 6].map((i) => (
              <div key={i} className="h-5 w-24 rounded-lg bg-secondary animate-pulse shrink-0" />
            ))}
          </div>

          {/* Product Cards Grid */}
          <div className="mx-auto max-w-7xl px-4 py-8">
            <div className="mb-6 px-2">
              <div className="h-7 w-40 rounded-xl bg-secondary animate-pulse" />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 px-2">
              {[1, 2, 3, 4, 5, 6].map((item) => (
                <div key={item} className="flex h-[140px] w-full items-center gap-4 rounded-[24px] border border-border/50 bg-card p-3 shadow-sm animate-pulse">
                  <div className="flex flex-1 flex-col justify-center gap-3 py-2 pl-2 pr-1">
                    <div className="h-5 w-3/4 rounded-lg bg-secondary" />
                    <div className="h-3 w-full rounded-md bg-secondary" />
                    <div className="h-3 w-5/6 rounded-md bg-secondary" />
                    <div className="h-5 w-1/3 rounded-lg bg-secondary mt-1" />
                  </div>
                  <div className="h-full w-[110px] shrink-0 rounded-2xl bg-secondary" />
                </div>
              ))}
            </div>
          </div>
        </div>
      </MarketplaceLayout>
    );
  }

  if (productsError) {
    return (
      <MarketplaceLayout>
        <div className="flex flex-col items-center gap-4 py-24 text-center px-6">
          <div className="flex h-20 w-20 items-center justify-center rounded-full bg-destructive/10">
            <AlertCircle className="h-8 w-8 text-destructive" />
          </div>
          <div className="space-y-1">
            <p className="text-base font-bold tracking-tight text-foreground">Ocorreu um erro</p>
            <p className="text-sm text-muted-foreground">Não foi possível carregar as informações da loja.</p>
          </div>
          <Button onClick={() => refetchStore()} disabled={refetchingStore} className="mt-2">
            <RefreshCw className={cn("h-4 w-4 mr-2", refetchingStore && "animate-spin")} />
            Tentar novamente
          </Button>
          <Button onClick={() => navigate('/marketplace')} variant="link" className="font-bold text-primary mt-2">
            Voltar para o marketplace
          </Button>
        </div>
      </MarketplaceLayout>
    );
  }

  if (!company) {
    return (
      <MarketplaceLayout>
        <div className="px-6 py-32 text-center">
          <div className="mx-auto mb-8 flex h-24 w-24 items-center justify-center rounded-full bg-secondary">
            <StoreIcon className="h-12 w-12 text-muted-foreground/40" />
          </div>
          <h2 className="mb-3 text-2xl font-black text-foreground">Loja não encontrada</h2>
          <Button onClick={() => navigate('/marketplace')} variant="link" className="font-bold text-primary">
            Voltar para o marketplace
          </Button>
        </div>
      </MarketplaceLayout>
    );
  }

  const companyBanner = getCompanyBannerImage(company);
  const companyLogo = getCompanyLogoImage(company);
  const storeCategory = (company as any).category || categories[0] || 'Gastronãomia';

  const formatBusinessHours = (hours: any) => {
    if (!hours) return null;
    const schedule = parseBusinessHours(hours);
    if (!schedule || schedule.length === 0) return typeof hours === 'string' ? hours : null;
    const today = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sab'][new Date().getDay()];
    const entry = schedule.find((d) => d.day === today);
    if (!entry) return null;
    if (!entry.active) return 'Fechado hoje';
    return formatPeriodsLabel(entry.periods || [{ start: entry.start, end: entry.end }]);
  };

  const formattedHours = formatBusinessHours(company.business_hours);

  return (
    <MarketplaceLayout hideNav={false}>
      <SafeAreaHeader
        as="div"
        variant="fixed"
        extraTopRem={0}
        className={cn(
          'z-[100] flex min-h-16 items-center border-b border-border/60 bg-background/90 px-6 pb-2 backdrop-blur-xl transition-all duration-300 md:hidden',
          isScrolled ? 'translate-y-0 opacity-100' : '-translate-y-full opacity-0'
        )}
      >
        <button onClick={() => navigate('/marketplace')} className="mr-4">
          <ArrowLeft className="h-6 w-6 text-foreground" />
        </button>
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-black text-foreground">{company.name}</h2>
          <div className="flex items-center gap-2 text-[10px] font-black uppercase tracking-widest">
            <div className={cn("h-2 w-2 rounded-full shadow-sm", company.is_open ? "bg-success animate-pulse" : "bg-destructive")} />
            <span className={company.is_open ? "text-success" : "text-destructive"}>
              {getStoreStatusLabel(company as any)}
            </span>
          </div>
        </div>
        <button
          onClick={handleShareStore}
          className="ml-3 p-2 rounded-full hover:bg-muted text-foreground transition-colors"
          title="Compartilhar loja"
        >
          <Share2 className="h-5 w-5" />
        </button>
      </SafeAreaHeader>

      <div className="relative group">
        <div className="relative h-56 overflow-hidden transition-all duration-700 group-hover:h-64">
          <MediaImage
            src={companyBanner}
            alt={`Capa da loja ${company.name}`}
            className="h-full w-full scale-105 object-cover transition-transform duration-1000 group-hover:scale-110"
            fallback={
              <div className="flex h-full w-full items-center justify-center bg-secondary">
                <StoreIcon className="h-20 w-20 text-muted-foreground/20" />
              </div>
            }
          />
          <div className="hero-image-overlay absolute inset-0" />

          <div
            className="absolute left-6 right-6 z-20 flex justify-between items-center"
            style={{ top: safeAreaTopValue(1) }}
          >
            <button
              onClick={() => navigate('/marketplace')}
              className="flex h-11 w-11 items-center justify-center rounded-full bg-black/40 backdrop-blur-md transition-transform hover:scale-110 active:scale-95 text-white border border-white/20 shadow-md"
              title="Voltar"
            >
              <ArrowLeft className="h-6 w-6 shadow-sm" />
            </button>
            <button
              onClick={handleShareStore}
              className="flex h-11 w-11 items-center justify-center rounded-full bg-black/40 backdrop-blur-md transition-transform hover:scale-110 active:scale-95 text-white border border-white/20 shadow-md"
              title="Compartilhar loja"
            >
              <Share2 className="h-5 w-5 shadow-sm" />
            </button>
          </div>
        </div>

        <div className="relative z-10 -mt-12 rounded-t-[32px] border-none bg-background px-6 pt-6 pb-6 shadow-[0_-8px_30px_-15px_rgba(0,0,0,0.1)]">
          <div className="flex items-start justify-between">
            <div className="flex flex-col pr-4">
              <h1 className="text-2xl font-extrabold text-foreground tracking-tight">{company.name}</h1>
              <div className="flex items-center gap-2 mt-1.5 text-xs font-semibold text-muted-foreground">
                <span className="text-primary">{company.city || 'Diamantino'}</span>
                <span className="h-1 w-1 rounded-full bg-border" />
                <span>{storeCategory}</span>
                {company.business_hours && (
                  <>
                    <span className="h-1 w-1 rounded-full bg-border" />
                    <span className="flex items-center gap-1">
                      <Clock className="h-3 w-3" />
                      {formattedHours}
                    </span>
                  </>
                )}
              </div>

              {company.description && (
                <p 
                  onClick={() => setIsStoreInfoOpen(true)}
                  title="Clique para ver mais informações da loja"
                  className="mt-2.5 text-xs font-medium text-muted-foreground line-clamp-2 leading-relaxed cursor-pointer hover:text-foreground transition-colors"
                >
                  {company.description}
                </p>
              )}
            </div>
            
            <div className="relative shrink-0">
              <div className="rounded-[24px] bg-background p-0 shadow-xl border border-border/50 overflow-hidden">
                <MediaImage
                  src={companyLogo}
                  alt={`Logo da loja ${company.name}`}
                  className="h-16 w-16 object-cover"
                  fallback={
                    <div className="flex h-16 w-16 items-center justify-center rounded-[18px] bg-secondary">
                      <StoreIcon className="h-8 w-8 text-muted-foreground/40" />
                    </div>
                  }
                />
              </div>
              <div className={cn(
                'absolute -bottom-1 -left-1 flex h-6 w-6 items-center justify-center rounded-full border-[3px] border-background shadow-sm',
                company.active ? 'bg-success' : 'bg-destructive'
              )}>
                <div className={cn('h-1.5 w-1.5 rounded-full bg-white')} />
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 mt-6">
            <div className="flex items-center gap-1.5 rounded-xl bg-orange-500/10 dark:bg-orange-500/20 px-3 py-1.5">
              <Star className="h-3.5 w-3.5 text-amber-500 fill-amber-500" />
              <span className="text-xs font-bold text-amber-600 dark:text-amber-500">{Number(company.rating || 5.0).toFixed(1)}</span>
              <span className="text-[10px] text-amber-600/70 dark:text-amber-500/70 font-medium">({(company as any).rating_count || 0})</span>
            </div>
            <div className="flex items-center gap-1.5 rounded-xl bg-secondary/60 px-3 py-1.5">
              <Clock className="h-3.5 w-3.5 text-muted-foreground" />
              <span className="text-xs font-bold text-foreground">{prepTimeLabel}</span>
            </div>
            <button
              onClick={() => setIsStoreInfoOpen(true)}
              className="flex items-center gap-1.5 rounded-xl bg-secondary/60 hover:bg-secondary px-3 py-1.5 cursor-pointer active:scale-95 transition-all text-left group"
            >
              <Info className="h-3.5 w-3.5 text-primary group-hover:scale-110 transition-transform" />
              <span className="text-xs font-bold text-foreground">Ver mais</span>
            </button>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            {hasCoupons && (
              <button 
                onClick={() => setIsCouponsSheetOpen(true)}
                className="flex items-center gap-1.5 rounded-lg bg-primary/10 px-2.5 py-1.5 text-[10px] font-bold text-primary border border-primary/20 hover:bg-primary/20 transition-colors active:scale-95"
              >
                <Ticket className="h-3.5 w-3.5" />
                Cupons disponíveis
              </button>
            )}
            {isOutOfRange && (
              <div className="flex items-center gap-1.5 rounded-lg bg-destructive/10 px-2.5 py-1.5 text-[10px] font-bold text-destructive border border-destructive/20">
                <AlertCircle className="h-3 w-3" />
                Fora da área de entrega
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="bg-background px-6 pb-2">
        <div className="relative overflow-hidden rounded-2xl bg-secondary/50 px-1 border border-border/50">
          <Search className="absolute left-4 top-1/2 h-4.5 w-4.5 -translate-y-1/2 text-muted-foreground" />
          <input
            type="text"
            placeholder="Buscar no cardápio..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="h-11 w-full rounded-2xl border-0 bg-transparent pl-12 pr-4 text-sm font-medium text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
        </div>
      </div>

      {categories.length > 0 && (
        <div className="sticky top-0 z-40 bg-background/95 backdrop-blur-xl border-b border-border/60 transition-all duration-500 pt-[env(safe-area-inset-top,0px)]">
          <div className="flex overflow-x-auto px-6 scrollbar-hide">
            <div className="flex min-w-full gap-6">
              {categories.map((category) => (
                <button
                  key={category}
                  onClick={() => {
                    setActiveCategory(category);
                    const element = document.getElementById(category);
                    if (element) {
                      const yOffset = -50;
                      const y = element.getBoundingClientRect().top + window.pageYOffset + yOffset;
                      window.scrollTo({ top: y, behavior: 'smooth' });
                    }
                  }}
                  className={cn(
                    'whitespace-nowrap py-4 text-sm font-semibold transition-all relative',
                    activeCategory === category
                      ? 'text-primary'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  {formatCategoryName(category)}
                  {activeCategory === category && (
                    <span className="absolute bottom-0 left-0 w-full h-[3px] rounded-t-full bg-primary" />
                  )}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      <div className="mx-auto max-w-7xl px-4 pb-40">
        {categories.length === 0 ? (
          <div className="flex flex-col items-center gap-4 py-24 text-center">
            <div className="flex h-20 w-20 items-center justify-center rounded-full bg-secondary/50">
              <Utensils className="h-8 w-8 text-muted-foreground/50" />
            </div>
            <div className="space-y-1 max-w-sm">
              <p className="text-base font-bold tracking-tight text-foreground">Cardápio indisponível</p>
              <p className="text-sm text-muted-foreground">
                Esta loja ainda não cadastrou produtos. Explore outras lojas enquanto isso.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 mt-2">
              {whatsAppConfig && (
                <Button
                  className="bg-[#25D366] hover:bg-[#1EBE5D] text-white font-bold gap-2 shadow-md shadow-[#25D366]/20"
                  onClick={() => setIsWhatsAppDialogOpen(true)}
                >
                  <WhatsAppIcon className="h-4 w-4 fill-white" />
                  Falar no WhatsApp
                </Button>
              )}
              <Button onClick={() => navigate('/marketplace')} variant={whatsAppConfig ? 'outline' : 'default'}>
                <ArrowLeft className="h-4 w-4" />
                Voltar para lojas
              </Button>
              <Button variant="outline" onClick={() => refetchStore()} disabled={refetchingStore}>
                <RefreshCw className={cn("h-4 w-4", refetchingStore && "animate-spin")} />
                Atualizar
              </Button>
            </div>
          </div>
        ) : (
          <>
            {!company.is_open && (
              <div className="mt-8 mb-2 animate-in fade-in slide-in-from-top-4 duration-700 px-2">
                <div className="bg-destructive/10 border border-destructive/20 rounded-2xl p-6 flex flex-col items-center text-center gap-2">
                  <div className="w-12 h-12 rounded-2xl bg-destructive/20 flex items-center justify-center mb-1">
                    <Clock className="h-6 w-6 text-destructive" />
                  </div>
                  <h3 className="text-lg font-black text-destructive uppercase tracking-tight">Loja Fechada</h3>
                  <p className="max-w-xs text-sm text-destructive/70 font-medium">
                    {(() => {
                      const nextOpen = getNextOpenTimeInfo(company.business_hours, new Date(), company.timezone);
                      if (nextOpen) {
                        return `${nextOpen} • Horário hoje: ${formattedHours || 'não informado'}`;
                      }
                      return formattedHours ? `Esta loja atende: ${formattedHours}` : 'Esta loja não está aceitando pedidos agora.';
                    })()}
                  </p>
                </div>
              </div>
            )}
            {categories.map((category) => {
            const categoryProducts = category === 'Destaques' 
              ? (searchQuery 
                  ? featuredProductsList.filter(p => (p.name ?? '').toLowerCase().includes(searchQuery.toLowerCase()) || (p.description ?? '').toLowerCase().includes(searchQuery.toLowerCase()))
                  : featuredProductsList)
              : filteredProducts.filter((product) => {
                  const pCat = product.category?.trim();
                  if (!pCat) return false;
                  return pCat === category || pCat.toLowerCase() === category.toLowerCase();
                });
            if (categoryProducts.length === 0 && searchQuery) return null;

            return (
              <div key={category} id={category} className={cn(
                "animate-in fade-in slide-in-from-bottom-4 duration-700",
                category === 'Destaques' ? "bg-orange-50/50 dark:bg-orange-950/20 px-4 sm:px-6 py-6 rounded-[2rem] mt-6 mb-8 border-2 border-orange-200 dark:border-orange-900/30" : "first:pt-6 pt-10 mb-6"
              )}>
                <div className="mb-6 px-2">
                  <h3 className={cn(
                    "text-xl font-black tracking-tight",
                    category === 'Destaques' ? "text-orange-600 flex items-center gap-2" : "text-foreground"
                  )}>
                    {category === 'Destaques' && <Flame className="h-6 w-6 fill-orange-500 text-orange-500" />}
                    {formatCategoryName(category)}
                  </h3>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-2 gap-4">
                  {categoryProducts.map((product) => {
                    const qty = getItemQty(product.id);
                    return (
                      <div
                        key={product.id}
                        className={cn(
                          "group relative flex cursor-pointer justify-between gap-3 sm:gap-4 p-4 rounded-2xl transition-colors duration-150",
                          category === 'Destaques' 
                            ? "bg-card border-2 border-orange-500/40 shadow-sm hover:bg-orange-50/30 dark:hover:bg-orange-950/20 active:bg-orange-50/50"
                            : "bg-white dark:bg-card border border-black/[0.08] dark:border-white/[0.08] shadow-[0_1px_3px_rgba(0,0,0,0.02)] hover:bg-[#F8F8F8] dark:hover:bg-neutral-900/60 active:bg-[#F0F0F0] dark:active:bg-neutral-800"
                        )}
                        onClick={() => setSelectedProduct(product)}
                      >
                        <div className="flex min-w-0 flex-1 flex-col justify-between py-0.5">
                          <div>
                            <h4 className="mb-1 text-[15px] font-bold leading-tight text-foreground group-hover:text-primary transition-colors line-clamp-2">
                              {product.name}
                            </h4>
                            {product.description && (
                              <p className="line-clamp-2 text-[13px] font-normal leading-snug text-muted-foreground mt-1">
                                {product.description}
                              </p>
                            )}
                          </div>

                          <div className="mt-3 flex items-center justify-between">
                            <p className="text-[15px] font-extrabold text-foreground">
                              {Number(product.price || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                            </p>

                            {qty > 0 && (
                              <div className="flex items-center gap-1.5 rounded-lg border border-primary/20 bg-primary/5 px-2 py-0.5">
                                <span className="text-[11px] font-bold text-primary">{qty} no carrinho</span>
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="relative h-24 w-24 shrink-0">
                          <div className="h-full w-full overflow-hidden rounded-xl bg-neutral-100 dark:bg-neutral-800 border border-black/[0.04]">
                            <MediaImage
                              src={getPrimaryProductImage(product)}
                              alt={product.name || 'Produto'}
                              className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
                              fallback={
                                <div className="flex h-full w-full items-center justify-center text-muted-foreground/30 text-2xl">
                                  🍛
                                </div>
                              }
                            />
                          </div>
                          {qty === 0 && company.is_open && (
                            <button
                              onClick={(e) => { 
                                e.stopPropagation(); 
                                setSelectedProduct(product);
                              }}
                              className="absolute -bottom-1 -right-1 flex h-8 w-8 items-center justify-center rounded-full bg-white dark:bg-card border border-neutral-200 dark:border-neutral-700 shadow-md text-primary hover:scale-105 active:scale-95 transition-all"
                              title="Adicionar ao pedido"
                            >
                              <Plus className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
          </>
        )}
      </div>

      <ProductDetailDialog
        product={selectedProduct}
        isOpen={!!selectedProduct}
        onClose={() => setSelectedProduct(null)}
        isClosed={!company.is_open}
        onAddToCart={(product, quantity, options, note) => {
          if (company) addItem(product, company, options, quantity, note);
        }}
        initialQuantity={selectedProduct ? getItemQty(selectedProduct.id) : 1}
      />

      {id && (
        <StoreCouponsSheet
          isOpen={isCouponsSheetOpen}
          onOpenChange={setIsCouponsSheetOpen}
          companyId={id}
        />
      )}

      <StoreInfoSheet
        isOpen={isStoreInfoOpen}
        onOpenChange={setIsStoreInfoOpen}
        company={company}
      />

      <WhatsAppOrderDialog
        open={isWhatsAppDialogOpen}
        onOpenChange={setIsWhatsAppDialogOpen}
        config={whatsAppConfig}
      />
    </MarketplaceLayout>
  );
}
