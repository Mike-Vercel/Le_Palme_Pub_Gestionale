/**
 * Typed client for the Le Palme Pub REST API (/api/v1).
 *
 * Used by the web app today and designed for the React Native/Expo app tomorrow:
 *  - web: same-origin cookies (`credentials: "include"`)
 *  - native: `getToken` returns the Better Auth bearer token stored in SecureStore
 */
import type {
  PrintAgentKeyDTO,
  PrinterCheckDTO,
  PrinterDTO,
  PrintingOverviewDTO,
  PrintJobDTO,
  PrintPreviewDTO,
  AdminComboDTO,
  AssistantReplyDTO,
  AddressSuggestionDTO,
  AdminCatalogDTO,
  AdminCouponDTO,
  AdminCustomerDetailDTO,
  AdminCustomerListItemDTO,
  AdminHoursDTO,
  AdminModifierGroupDTO,
  AdminOrderDetailDTO,
  AdminOrderListItemDTO,
  AdminProductDTO,
  AdminRiderDTO,
  AdminStaffDTO,
  AdminStaffPasswordDTO,
  AdminSupportTicketDTO,
  AdminZoneDTO,
  AnalyticsDTO,
  DiningRoomDTO,
  StaffMenuDTO,
  StaffOrderResultDTO,
  OpenTabDTO,
  TabDetailDTO,
  TabPrintsDTO,
  TabReprintResultDTO,
  DayCloseDTO,
  DayCloseScreenDTO,
  AuditEntryDTO,
  AvailabilityPatchDTO,
  DashboardDTO,
  KitchenBoardDTO,
  LoyaltyRewardDTO,
  ApiErrorBody,
  CartLineInput,
  CartQuoteDTO,
  CatalogDTO,
  CheckoutResultDTO,
  CouponPublicDTO,
  DaySlotsDTO,
  DeliveryAreaDTO,
  DeliveryQuoteDTO,
  GeocodedAddressDTO,
  LoyaltySummaryDTO,
  MeDTO,
  NotificationDTO,
  OrderSummaryDTO,
  OrderTrackingDTO,
  Paginated,
  ProductDTO,
  RestaurantPublicDTO,
  RiderHomeDTO,
  RiderLocationDTO,
  SavedAddressDTO,
  ServiceStatusDTO,
  SupportTicketDTO,
} from "@lepalme/types";
import type { z } from "zod";
import type {
  printerInput,
  accountCartSync,
  adminOrdersQuery,
  availabilityBatchInput,
  categoryInput,
  closureInput,
  couponInput,
  deliveryZoneInput,
  diningRoomInput,
  staffMenuProductInput,
  staffOrderInput,
  tabCoversInput,
  tabMoveInput,
  tabUpdateInput,
  tabCloseInput,
  tabPayInput,
  tabPrintInput,
  tabRemoveInput,
  dayCloseInput,
  diningTableAddInput,
  diningTableInput,
  loyaltyAdjustInput,
  loyaltyConfigInput,
  loyaltyRewardInput,
  modifierGroupInput,
  openingHoursInput,
  orderCommandRequest,
  pauseOrdersInput,
  productInput,
  refundRequest,
  riderInput,
  riderUpdateInput,
  settingsInput,
  staffInput,
  staffUpdateInput,
  passwordChangeInput,
  supportReplyInput,
  cartQuoteRequest,
  checkoutRequest,
  deliveryQuoteRequest,
  deviceTokenInput,
  pushSubscriptionInput,
  riderDeliveryAction,
  riderLocationInput,
  savedAddressInput,
  supportTicketInput,
  updateConsents,
  updateProfile,
} from "@lepalme/validation";

/** Combo editor payload (validated on the server). */
export interface AdminComboInput {
  name: string;
  description: string | null;
  priceCents: number;
  isVisible: boolean;
  items: { productId: string; quantity: number }[];
}

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly fieldErrors: Record<string, string[]> | undefined;
  readonly details: unknown;

  constructor(status: number, body: ApiErrorBody["error"]) {
    super(body.message);
    this.name = "ApiError";
    this.status = status;
    this.code = body.code;
    this.fieldErrors = body.fieldErrors;
    this.details = body.details;
  }

  get isNetwork() {
    return this.code === "NETWORK";
  }
}

export interface ApiClientOptions {
  /** e.g. "https://lepalmepub.it/api/v1" (native) or "/api/v1" (web). */
  baseUrl: string;
  getToken?: () => Promise<string | null> | string | null;
  fetch?: typeof fetch;
  /** Extra headers on every call (app version, platform…). */
  headers?: () => Record<string, string>;
}

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export function createApiClient(options: ApiClientOptions) {
  const doFetch = options.fetch ?? fetch;

  async function request<T>(
    method: Method,
    path: string,
    body?: unknown,
    init: { signal?: AbortSignal; idempotencyKey?: string } = {},
  ): Promise<T> {
    const headers: Record<string, string> = { Accept: "application/json", ...(options.headers?.() ?? {}) };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (init.idempotencyKey) headers["Idempotency-Key"] = init.idempotencyKey;
    const token = options.getToken ? await options.getToken() : null;
    if (token) headers.Authorization = `Bearer ${token}`;

    let res: Response;
    try {
      res = await doFetch(`${options.baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: options.getToken ? "omit" : "include",
        signal: init.signal,
      });
    } catch (error) {
      if ((error as Error)?.name === "AbortError") throw error;
      throw new ApiError(0, {
        code: "NETWORK",
        message: "Connessione assente o instabile. Controlla la rete e riprova.",
      });
    }

    const text = await res.text();
    const data = text ? (JSON.parse(text) as unknown) : null;
    if (!res.ok) {
      const err = (data as ApiErrorBody | null)?.error ?? {
        code: "HTTP_" + res.status,
        message: "Si è verificato un errore. Riprova.",
      };
      throw new ApiError(res.status, err);
    }
    return data as T;
  }

  const qs = (params: Record<string, string | number | undefined | null>) => {
    const s = new URLSearchParams();
    for (const [k, v] of Object.entries(params))
      if (v !== undefined && v !== null && v !== "") s.set(k, String(v));
    const str = s.toString();
    return str ? `?${str}` : "";
  };

  return {
    request,
    restaurant: {
      get: (signal?: AbortSignal) =>
        request<RestaurantPublicDTO>("GET", "/restaurant", undefined, { signal }),
      status: (signal?: AbortSignal) =>
        request<ServiceStatusDTO>("GET", "/restaurant/status", undefined, { signal }),
      slots: (fulfillmentType: "DELIVERY" | "PICKUP") =>
        request<{ days: DaySlotsDTO[] }>("GET", `/restaurant/slots${qs({ fulfillmentType })}`),
    },
    catalog: {
      get: (signal?: AbortSignal) => request<CatalogDTO>("GET", "/catalog", undefined, { signal }),
      product: (slug: string) => request<ProductDTO>("GET", `/catalog/products/${encodeURIComponent(slug)}`),
      search: (q: string, signal?: AbortSignal) =>
        request<{ results: ProductDTO[] }>("GET", `/catalog/search${qs({ q })}`, undefined, { signal }),
    },
    cart: {
      quote: (input: z.input<typeof cartQuoteRequest>, signal?: AbortSignal) =>
        request<CartQuoteDTO>("POST", "/cart/quote", input, { signal }),
      getAccountCart: () => request<{ lines: CartLineInput[]; couponCode: string | null }>("GET", "/me/cart"),
      saveAccountCart: (input: z.input<typeof accountCartSync>) =>
        request<{ ok: true }>("PUT", "/me/cart", input),
    },
    geo: {
      suggest: (q: string, session?: string, signal?: AbortSignal) =>
        request<{ suggestions: AddressSuggestionDTO[] }>(
          "GET",
          `/geo/suggest${qs({ q, session })}`,
          undefined,
          { signal },
        ),
      details: (id: string, session?: string) =>
        request<{ address: GeocodedAddressDTO }>("GET", `/geo/place${qs({ id, session })}`),
      reverse: (lat: number, lng: number) =>
        request<{ address: GeocodedAddressDTO | null }>("GET", `/geo/reverse${qs({ lat, lng })}`),
    },
    delivery: {
      quote: (input: z.input<typeof deliveryQuoteRequest>) =>
        request<DeliveryQuoteDTO>("POST", "/delivery/quote", input),
      area: () => request<DeliveryAreaDTO>("GET", "/delivery/area"),
    },
    /** "Dim", the site assistant: the client keeps the conversation and sends it each time. */
    assistant: {
      ask: (messages: { role: "user" | "assistant"; content: string }[]) =>
        request<AssistantReplyDTO>("POST", "/assistant", { messages }),
    },
    checkout: {
      placeOrder: (input: z.input<typeof checkoutRequest>) =>
        request<CheckoutResultDTO>("POST", "/checkout/orders", input, {
          idempotencyKey: input.idempotencyKey,
        }),
      simulatePayment: (publicId: string, outcome: "succeed" | "fail") =>
        request<{ ok: true }>("POST", `/dev/payments/${encodeURIComponent(publicId)}`, { outcome }),
    },
    orders: {
      track: (publicId: string, signal?: AbortSignal) =>
        request<OrderTrackingDTO>("GET", `/orders/${encodeURIComponent(publicId)}`, undefined, { signal }),
      riderLocation: (publicId: string) =>
        request<{ location: RiderLocationDTO | null }>(
          "GET",
          `/orders/${encodeURIComponent(publicId)}/rider-location`,
        ),
      routeGeometry: (publicId: string) =>
        request<{ geometry: [number, number][] | null }>(
          "GET",
          `/orders/${encodeURIComponent(publicId)}/route-geometry`,
        ),
      cancel: (publicId: string, reason: string) =>
        request<OrderTrackingDTO>("POST", `/orders/${encodeURIComponent(publicId)}/cancel`, { reason }),
      claim: (publicId: string) =>
        request<{ ok: true }>("POST", `/orders/${encodeURIComponent(publicId)}/claim`, {}),
      paymentIntent: (publicId: string) =>
        request<{ clientSecret: string | null; status: string; payOnReceipt: boolean }>(
          "GET",
          `/orders/${encodeURIComponent(publicId)}/payment`,
        ),
    },
    me: {
      get: () => request<MeDTO>("GET", "/me"),
      /** The signed-in person's own password (the temporary one at the first sign-in). */
      changePassword: (input: z.input<typeof passwordChangeInput>) =>
        request<{ ok: true }>("POST", "/me/password", input),
      update: (input: z.input<typeof updateProfile>) => request<MeDTO>("PATCH", "/me", input),
      consents: (input: z.input<typeof updateConsents>) => request<MeDTO>("PUT", "/me/consents", input),
      orders: (cursor?: string, status?: "active" | "history" | "all") =>
        request<Paginated<OrderSummaryDTO>>("GET", `/me/orders${qs({ cursor, status })}`),
      reorder: (orderId: string) =>
        request<{ lines: CartLineInput[]; unavailable: string[]; changedPrices: string[] }>(
          "POST",
          `/me/orders/${orderId}/reorder`,
          {},
        ),
      /** Sign-up with an e-mail code, last step: name and password (the phone is asked at checkout). */
      completeSignup: (input: { firstName: string; lastName: string; password: string }) =>
        request<{ ok: true }>("POST", "/me/signup", input),
      addresses: {
        list: () => request<{ addresses: SavedAddressDTO[] }>("GET", "/me/addresses"),
        create: (input: z.input<typeof savedAddressInput>) =>
          request<SavedAddressDTO>("POST", "/me/addresses", input),
        update: (id: string, input: z.input<typeof savedAddressInput>) =>
          request<SavedAddressDTO>("PUT", `/me/addresses/${id}`, input),
        remove: (id: string) => request<{ ok: true }>("DELETE", `/me/addresses/${id}`),
      },
      favorites: {
        list: () => request<{ productIds: string[] }>("GET", "/me/favorites"),
        add: (productId: string) => request<{ ok: true }>("PUT", `/me/favorites/${productId}`, {}),
        remove: (productId: string) => request<{ ok: true }>("DELETE", `/me/favorites/${productId}`),
      },
      coupons: () => request<{ coupons: CouponPublicDTO[] }>("GET", "/me/coupons"),
      loyalty: () => request<LoyaltySummaryDTO>("GET", "/me/loyalty"),
      redeemReward: (rewardId: string) =>
        request<{ coupon: CouponPublicDTO }>("POST", "/me/loyalty/redeem", { rewardId }),
      notifications: (cursor?: string) =>
        request<Paginated<NotificationDTO> & { unread: number }>("GET", `/me/notifications${qs({ cursor })}`),
      markNotificationsRead: (ids?: string[]) =>
        request<{ ok: true }>("POST", "/me/notifications/read", ids ? { ids } : {}),
      exportData: () => request<Record<string, unknown>>("GET", "/me/export"),
      deleteAccount: () => request<{ ok: true }>("DELETE", "/me", { confirmation: "ELIMINA" }),
      devices: {
        register: (input: z.input<typeof deviceTokenInput>) =>
          request<{ ok: true }>("POST", "/me/devices", input),
        unregister: (token: string) => request<{ ok: true }>("DELETE", `/me/devices${qs({ token })}`),
      },
    },
    offers: {
      list: () => request<{ coupons: CouponPublicDTO[] }>("GET", "/offers"),
    },
    support: {
      create: (input: z.input<typeof supportTicketInput>) =>
        request<SupportTicketDTO>("POST", "/support/tickets", input),
    },
    /** Rider app: shift, deliveries and live position during deliveries. */
    rider: {
      home: (signal?: AbortSignal) => request<RiderHomeDTO>("GET", "/rider/me", undefined, { signal }),
      setOnline: (online: boolean) => request<RiderHomeDTO>("PUT", "/rider/availability", { online }),
      action: (orderId: string, input: z.input<typeof riderDeliveryAction>) =>
        request<RiderHomeDTO>("POST", `/rider/deliveries/${orderId}/actions`, input),
      location: (input: z.input<typeof riderLocationInput>) =>
        request<{ tracking: boolean }>("POST", "/rider/location", input),
    },
    /** Staff API (kitchen display, admin panel, future native admin). */
    admin: {
      kitchen: (signal?: AbortSignal) =>
        request<KitchenBoardDTO>("GET", "/admin/kitchen", undefined, { signal }),
      dashboard: (signal?: AbortSignal) =>
        request<DashboardDTO>("GET", "/admin/dashboard", undefined, { signal }),
      pause: (input: z.input<typeof pauseOrdersInput>) =>
        request<DashboardDTO>("POST", "/admin/pause", input),
      orders: {
        list: (
          query: {
            status?: string;
            fulfillmentType?: "DELIVERY" | "PICKUP" | "DINE_IN";
            q?: string;
            from?: string;
            to?: string;
            cursor?: string;
            limit?: number;
          } = {},
        ) => request<Paginated<AdminOrderListItemDTO>>("GET", `/admin/orders${qs(query)}`),
        get: (id: string, signal?: AbortSignal) =>
          request<AdminOrderDetailDTO>("GET", `/admin/orders/${id}`, undefined, { signal }),
        /** Menu, rooms and coperto for "Nuova comanda". */
        menu: (signal?: AbortSignal) =>
          request<StaffMenuDTO>("GET", "/admin/orders/menu", undefined, { signal }),
        /** "Aggiungi al menu" from the comanda: a product the menu did not have yet. */
        addToMenu: (input: z.input<typeof staffMenuProductInput>) =>
          request<{ categoryId: string; product: StaffMenuDTO["categories"][number]["products"][number] }>(
            "POST",
            "/admin/orders/menu",
            input,
          ),
        /** A comanda taken by the staff: accepted and printed at once. */
        create: (input: z.input<typeof staffOrderInput>) =>
          request<StaffOrderResultDTO>("POST", "/admin/orders", input),
        command: (id: string, input: z.input<typeof orderCommandRequest>) =>
          request<AdminOrderDetailDTO>("POST", `/admin/orders/${id}/commands`, input),
        refund: (id: string, input: z.input<typeof refundRequest>) =>
          request<AdminOrderDetailDTO>("POST", `/admin/orders/${id}/refunds`, input),
        /** Where the order's tickets were printed. */
        prints: (id: string, signal?: AbortSignal) =>
          request<{ jobs: PrintJobDTO[]; printers: number }>("GET", `/admin/orders/${id}/print`, undefined, {
            signal,
          }),
        /** Print the order again (one printer, or all of its printers). */
        print: (id: string, printerId: string | null = null) =>
          request<{ printers: number }>("POST", `/admin/orders/${id}/print`, { printerId }),
      },
      /** Open tables and takeaways ("conti"): additions, moves, coperti, closing. */
      tabs: {
        list: (signal?: AbortSignal) =>
          request<{ tabs: OpenTabDTO[] }>("GET", "/admin/tabs", undefined, { signal }),
        get: (id: string, signal?: AbortSignal) =>
          request<TabDetailDTO>("GET", `/admin/tabs/${id}`, undefined, { signal }),
        rename: (id: string, input: z.input<typeof tabUpdateInput>) =>
          request<TabDetailDTO>("PATCH", `/admin/tabs/${id}`, input),
        covers: (id: string, input: z.input<typeof tabCoversInput>) =>
          request<TabDetailDTO>("POST", `/admin/tabs/${id}/covers`, input),
        move: (id: string, input: z.input<typeof tabMoveInput>) =>
          request<TabDetailDTO>("POST", `/admin/tabs/${id}/move`, input),
        close: (id: string, input: z.input<typeof tabCloseInput>) =>
          request<TabDetailDTO>("POST", `/admin/tabs/${id}/close`, input),
        reopen: (id: string) => request<TabDetailDTO>("POST", `/admin/tabs/${id}/reopen`, {}),
        /** Someone pays their part now (cash or card): the lines stay on the bill, marked paid. */
        pay: (id: string, input: z.input<typeof tabPayInput>) =>
          request<TabDetailDTO>("POST", `/admin/tabs/${id}/payments`, input),
        /** A payment made by mistake: the lines are to be paid again. */
        unpay: (id: string, paymentId: string) =>
          request<TabDetailDTO>("DELETE", `/admin/tabs/${id}/payments/${paymentId}`),
        /** Lines taken off (the stations that printed them get a «TOLTO» ticket). */
        remove: (id: string, input: z.input<typeof tabRemoveInput>) =>
          request<TabDetailDTO>("POST", `/admin/tabs/${id}/remove`, input),
        /** How each comanda printed, and the printers to choose from for a reprint. */
        prints: (id: string, signal?: AbortSignal) =>
          request<TabPrintsDTO>("GET", `/admin/tabs/${id}/print`, undefined, { signal }),
        /** Print comande of the tab again: where they normally go, or on one printer. */
        print: (id: string, input: z.input<typeof tabPrintInput>) =>
          request<TabReprintResultDTO>("POST", `/admin/tabs/${id}/print`, input),
      },
      /** "Chiusura di giornata": the day so far, closing it, past closures. */
      dayClose: {
        screen: (signal?: AbortSignal) =>
          request<DayCloseScreenDTO>("GET", "/admin/day-close", undefined, { signal }),
        get: (id: string, signal?: AbortSignal) =>
          request<DayCloseDTO>("GET", `/admin/day-close/${id}`, undefined, { signal }),
        close: (input: z.input<typeof dayCloseInput>) =>
          request<{ close: DayCloseDTO; printers: number }>("POST", "/admin/day-close", input),
        print: (id: string) => request<{ printers: number }>("POST", `/admin/day-close/${id}/print`, {}),
      },
      /** Restaurant printers and the computers that drive them. */
      printing: {
        overview: (signal?: AbortSignal) =>
          request<PrintingOverviewDTO>("GET", "/admin/printing", undefined, { signal }),
        createAgent: (name: string) => request<PrintAgentKeyDTO>("POST", "/admin/printing/agents", { name }),
        renameAgent: (id: string, name: string) =>
          request<{ ok: true }>("PATCH", `/admin/printing/agents/${id}`, { name }),
        renewAgentKey: (id: string) => request<PrintAgentKeyDTO>("POST", `/admin/printing/agents/${id}/key`),
        removeAgent: (id: string) => request<{ ok: true }>("DELETE", `/admin/printing/agents/${id}`),
        /** The print computer searches the restaurant network for printers. */
        scan: (id: string) => request<{ ok: true }>("POST", `/admin/printing/agents/${id}/scan`),
        createPrinter: (input: z.input<typeof printerInput>) =>
          request<PrinterDTO>("POST", "/admin/printing/printers", input),
        updatePrinter: (id: string, input: z.input<typeof printerInput>) =>
          request<PrinterDTO>("PUT", `/admin/printing/printers/${id}`, input),
        removePrinter: (id: string) => request<{ ok: true }>("DELETE", `/admin/printing/printers/${id}`),
        test: (id: string) => request<PrintJobDTO>("POST", `/admin/printing/printers/${id}/test`),
        preview: (id: string, orderId?: string) =>
          request<PrintPreviewDTO>("GET", `/admin/printing/printers/${id}/preview${qs({ orderId })}`),
        jobAction: (id: string, action: "retry" | "cancel") =>
          request<{ ok: true }>("POST", `/admin/printing/jobs/${id}`, { action }),
        /** "Controllo stampanti…": ask the print computers to check every printer now. */
        check: () =>
          request<{ requestedAt: string; printers: number; live: boolean }>("POST", "/admin/printing/check"),
        checkResult: (since: string, signal?: AbortSignal) =>
          request<PrinterCheckDTO>("GET", `/admin/printing/check${qs({ since })}`, undefined, { signal }),
      },
      /** Combos: several dishes at a special price. */
      combos: {
        list: () => request<{ combos: AdminComboDTO[] }>("GET", "/admin/combos"),
        create: (input: AdminComboInput) => request<AdminComboDTO>("POST", "/admin/combos", input),
        update: (id: string, input: AdminComboInput) =>
          request<AdminComboDTO>("PUT", `/admin/combos/${id}`, input),
        remove: (id: string) => request<{ ok: true }>("DELETE", `/admin/combos/${id}`),
      },
      /** Dining rooms and their tables ("Sale e tavoli"): every change answers with all the rooms. */
      rooms: {
        list: (signal?: AbortSignal) =>
          request<{ rooms: DiningRoomDTO[] }>("GET", "/admin/rooms", undefined, { signal }),
        create: (input: z.input<typeof diningRoomInput>) =>
          request<{ rooms: DiningRoomDTO[] }>("POST", "/admin/rooms", input),
        rename: (id: string, name: string) =>
          request<{ rooms: DiningRoomDTO[] }>("PATCH", `/admin/rooms/${id}`, { name }),
        remove: (id: string) => request<{ rooms: DiningRoomDTO[] }>("DELETE", `/admin/rooms/${id}`),
        reorder: (ids: string[]) => request<{ rooms: DiningRoomDTO[] }>("PUT", "/admin/rooms/order", { ids }),
        addTable: (roomId: string, input: z.input<typeof diningTableAddInput> = {}) =>
          request<{ rooms: DiningRoomDTO[] }>("POST", `/admin/rooms/${roomId}/tables`, input),
        updateTable: (id: string, input: z.input<typeof diningTableInput>) =>
          request<{ rooms: DiningRoomDTO[] }>("PATCH", `/admin/tables/${id}`, input),
        removeTable: (id: string) => request<{ rooms: DiningRoomDTO[] }>("DELETE", `/admin/tables/${id}`),
      },
      catalog: {
        get: () => request<AdminCatalogDTO>("GET", "/admin/catalog"),
        availability: (input: z.input<typeof availabilityBatchInput>) =>
          request<{ patches: AvailabilityPatchDTO[] }>("POST", "/admin/products/availability", input),
        createProduct: (input: z.input<typeof productInput>) =>
          request<AdminProductDTO>("POST", "/admin/products", input),
        updateProduct: (id: string, input: z.input<typeof productInput>) =>
          request<AdminProductDTO>("PUT", `/admin/products/${id}`, input),
        deleteProduct: (id: string) => request<{ ok: true }>("DELETE", `/admin/products/${id}`),
        deletePhoto: (id: string, imageId: string) =>
          request<AdminProductDTO>("DELETE", `/admin/products/${id}/photos/${imageId}`),
        createCategory: (input: z.input<typeof categoryInput>) =>
          request<AdminCatalogDTO>("POST", "/admin/categories", input),
        updateCategory: (id: string, input: z.input<typeof categoryInput>) =>
          request<AdminCatalogDTO>("PUT", `/admin/categories/${id}`, input),
        deleteCategory: (id: string) => request<AdminCatalogDTO>("DELETE", `/admin/categories/${id}`),
        reorderCategories: (ids: string[]) =>
          request<AdminCatalogDTO>("PUT", "/admin/categories/order", { ids }),
        reorderProducts: (categoryId: string, ids: string[]) =>
          request<AdminCatalogDTO>("PUT", `/admin/categories/${categoryId}/products`, { ids }),
        createGroup: (input: z.input<typeof modifierGroupInput>) =>
          request<AdminModifierGroupDTO>("POST", "/admin/modifier-groups", input),
        updateGroup: (id: string, input: z.input<typeof modifierGroupInput>) =>
          request<AdminModifierGroupDTO>("PUT", `/admin/modifier-groups/${id}`, input),
      },
      settings: {
        get: () => request<AdminSettingsResponse>("GET", "/admin/settings"),
        update: (input: z.input<typeof settingsInput>) =>
          request<AdminSettingsResponse>("PUT", "/admin/settings", input),
      },
      hours: {
        get: () => request<AdminHoursDTO>("GET", "/admin/hours"),
        replace: (input: z.input<typeof openingHoursInput>) =>
          request<AdminHoursDTO>("PUT", "/admin/hours", input),
        addClosure: (input: z.input<typeof closureInput>) =>
          request<AdminHoursDTO>("POST", "/admin/closures", input),
        removeClosure: (id: string) => request<AdminHoursDTO>("DELETE", `/admin/closures/${id}`),
      },
      zones: {
        list: () => request<{ zones: AdminZoneDTO[] }>("GET", "/admin/zones"),
        create: (input: z.input<typeof deliveryZoneInput>) =>
          request<AdminZoneDTO>("POST", "/admin/zones", input),
        update: (id: string, input: z.input<typeof deliveryZoneInput>) =>
          request<AdminZoneDTO>("PUT", `/admin/zones/${id}`, input),
        remove: (id: string) => request<{ ok: true }>("DELETE", `/admin/zones/${id}`),
      },
      riders: {
        list: () => request<{ riders: AdminRiderDTO[] }>("GET", "/admin/riders"),
        create: (input: z.input<typeof riderInput>) =>
          request<{ riderId: string; invited: boolean }>("POST", "/admin/riders", input),
        update: (id: string, input: z.input<typeof riderUpdateInput>) =>
          request<{ riders: AdminRiderDTO[] }>("PATCH", `/admin/riders/${id}`, input),
        resendInvite: (id: string) => request<{ ok: true }>("POST", `/admin/riders/${id}/invite`, {}),
      },
      coupons: {
        list: () => request<{ coupons: AdminCouponDTO[] }>("GET", "/admin/coupons"),
        create: (input: z.input<typeof couponInput>) =>
          request<AdminCouponDTO>("POST", "/admin/coupons", input),
        update: (id: string, input: z.input<typeof couponInput>) =>
          request<AdminCouponDTO>("PUT", `/admin/coupons/${id}`, input),
        archive: (id: string) => request<{ ok: true }>("DELETE", `/admin/coupons/${id}`),
      },
      loyalty: {
        get: () => request<AdminLoyaltyResponse>("GET", "/admin/loyalty"),
        update: (input: z.input<typeof loyaltyConfigInput>) =>
          request<AdminLoyaltyResponse>("PUT", "/admin/loyalty", input),
        createReward: (input: z.input<typeof loyaltyRewardInput>) =>
          request<AdminLoyaltyResponse>("POST", "/admin/loyalty/rewards", input),
        updateReward: (id: string, input: z.input<typeof loyaltyRewardInput>) =>
          request<AdminLoyaltyResponse>("PUT", `/admin/loyalty/rewards/${id}`, input),
        adjust: (input: z.input<typeof loyaltyAdjustInput>) =>
          request<{ ok: true }>("POST", "/admin/loyalty/adjust", input),
      },
      customers: {
        list: (q?: string, cursor?: string) =>
          request<Paginated<AdminCustomerListItemDTO>>("GET", `/admin/customers${qs({ q, cursor })}`),
        get: (id: string) => request<AdminCustomerDetailDTO>("GET", `/admin/customers/${id}`),
        /** The customer joins the team with this role (titolari only). */
        promote: (id: string, role: "STAFF" | "ADMIN" | "SUPER_ADMIN") =>
          request<{ ok: true }>("POST", `/admin/customers/${id}/promote`, { role }),
      },
      analytics: (range: "today" | "7d" | "30d" | "custom", from?: string, to?: string) =>
        request<AnalyticsDTO>("GET", `/admin/analytics${qs({ range, from, to })}`),
      support: {
        list: (status?: "open" | "closed", cursor?: string) =>
          request<Paginated<AdminSupportTicketDTO> & { openCount: number }>(
            "GET",
            `/admin/support${qs({ status, cursor })}`,
          ),
        get: (id: string) => request<AdminSupportTicketDTO>("GET", `/admin/support/${id}`),
        reply: (id: string, input: z.input<typeof supportReplyInput>) =>
          request<AdminSupportTicketDTO>("POST", `/admin/support/${id}/replies`, input),
        setStatus: (id: string, status: AdminSupportTicketDTO["status"]) =>
          request<AdminSupportTicketDTO>("PATCH", `/admin/support/${id}`, { status }),
      },
      staff: {
        list: () => request<{ staff: AdminStaffDTO[] }>("GET", "/admin/staff"),
        create: (input: z.input<typeof staffInput>) =>
          request<AdminStaffPasswordDTO>("POST", "/admin/staff", input),
        update: (id: string, input: z.input<typeof staffUpdateInput>) =>
          request<{ staff: AdminStaffDTO[] }>("PATCH", `/admin/staff/${id}`, input),
        /** A new temporary password (forgotten password): signs the person out everywhere. */
        resetPassword: (id: string) =>
          request<AdminStaffPasswordDTO>("POST", `/admin/staff/${id}/password`, {}),
      },
      audit: (cursor?: string, entityType?: string, entityId?: string) =>
        request<Paginated<AuditEntryDTO>>("GET", `/admin/audit${qs({ cursor, entityType, entityId })}`),
    },
    push: {
      subscribe: (input: z.input<typeof pushSubscriptionInput>) =>
        request<{ ok: true }>("POST", "/push/subscriptions", input),
      unsubscribe: (endpoint: string) =>
        request<{ ok: true }>("DELETE", `/push/subscriptions${qs({ endpoint })}`),
    },
  };
}

export interface AdminLoyaltyResponse {
  config: {
    enabled: boolean;
    programName: string;
    pointsPerEuro: number;
    tiers: { key: string; name: string; minLifetimePoints: number; multiplierBps: number }[];
    expiryMonths: number | null;
    birthdayBonusPoints: number;
    signupBonusPoints: number;
  };
  rewards: (LoyaltyRewardDTO & {
    couponType: string;
    percentBps: number | null;
    amountCents: number | null;
    validDays: number;
    isActive: boolean;
  })[];
  members: number;
}

/** Restaurant settings as edited in "Impostazioni" (same shape as the settings input, plus derived data). */
export type AdminSettingsResponse = z.output<typeof settingsInput> & {
  timezone: string;
  ordersPaused: boolean;
  pausedUntil: string | null;
  pauseReason: string | null;
};

export type ApiClient = ReturnType<typeof createApiClient>;
