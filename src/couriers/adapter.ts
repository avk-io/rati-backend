/**
 * Courier abstraction.
 *
 * Every courier implements this interface. Orders, checkout and the dashboard
 * only ever talk to this interface, so replacing a demo adapter with a real
 * courier integration is one new file plus one registry entry.
 */

export type ServiceMode = "Surface" | "Air";

export interface CourierCapabilities {
  id: string;
  name: string;
  services: { code: string; name: string; mode: ServiceMode }[];
  maxWeightGrams: number;
  maxDimensionsCm: { length: number; width: number; height: number };
  supportsCod: boolean;
  label: { format: "4x6" };
  /** Demo adapters never contact a courier; the API surfaces this flag. */
  isDemo: boolean;
}

export interface RateInput {
  pickupPincode: string;
  deliveryPincode: string;
  /** Actual parcel weight in grams. */
  weightGrams: number;
  dimensionsCm: { length: number; width: number; height: number };
  paymentMode: "prepaid" | "cod";
  codAmountPaise?: number;
}

export interface RateQuote {
  provider: string;
  courier: string;
  serviceCode: string;
  service: ServiceMode;
  amountPaise: number;
  wholesaleAmountPaise?: number;
  rtoAmountPaise: number;
  deliveryDays: number;
  /** YYYY-MM-DD */
  etaDate: string;
  chargeableWeightGrams: number;
  isDemo: boolean;
  recommended: boolean;
}

export interface BookingRequest {
  orderRef: string;
  pickup: {
    label: string;
    house: string;
    landmark?: string | null;
    city: string;
    state: string;
    pincode: string;
  };
  delivery: {
    name: string;
    phone: string;
    house: string;
    landmark?: string | null;
    city: string;
    state: string;
    pincode: string;
  };
  weightGrams: number;
  dimensionsCm: { length: number; width: number; height: number };
  paymentMode: "prepaid" | "cod";
  codAmountPaise: number;
  declaredValuePaise: number;
  items: { name: string; quantity: number }[];
  serviceCode: string;
}

export interface BookingResult {
  /** Courier-side shipment reference. */
  providerShipmentId: string;
  awb: string;
  bookedAt: Date;
  /** Quote fields the courier confirmed at booking time, where available. */
  chargedAmountPaise?: number;
  wholesaleCostPaise?: number;
  rtoAmountPaise?: number;
  expectedDelivery?: string;
  chargeableWeightGrams?: number;
}

export interface TrackingScan {
  status: string;
  location: string;
  time: string;
  remark?: string;
}

export interface LabelShipment {
  awb: string;
  courier: string;
  service: string;
  serviceCode?: string | null;
  pickupDate: string;
  expectedDelivery: string;
  weightGrams: number;
  isDemo: boolean;
}

export interface LabelOrder {
  orderRef: string;
  customer: { name: string; phone: string };
  address: { house: string; landmark?: string | null };
  city: string;
  state: string;
  pincode: string;
  paymentMode: "prepaid" | "cod";
  codAmountPaise: number;
  items: { name: string; quantity: number }[];
}

export interface LabelBrand {
  name: string;
  pickup: {
    label: string;
    house: string;
    landmark?: string | null;
    city: string;
    state: string;
    pincode: string;
  };
}

export interface CourierAdapter {
  readonly id: string;

  capabilities(): CourierCapabilities;

  /**
   * False when required credentials/configuration are missing. An unavailable
   * courier is never listed and never quoted — no placeholder data is produced.
   */
  isAvailable(): boolean;

  getRates(input: RateInput): Promise<RateQuote[]>;

  /**
   * `idempotencyKey` is the courier's dedupe handle where the API supports one.
   * Callers must pass the same key when retrying an ambiguous booking.
   */
  book(input: BookingRequest, idempotencyKey: string): Promise<BookingResult>;

  /** Printable 4x6 label HTML rendered from shipment data. Never stored. */
  label(shipment: LabelShipment, order: LabelOrder, brand: LabelBrand): string;

  track(providerShipmentId: string): Promise<TrackingScan[]>;

  /**
   * Optional lookup by order reference / idempotency handle to reconcile timed-out
   * bookings (`BookingAttempt.state === "unknown"`).
   */
  lookupBooking?(
    orderRef: string,
    idempotencyKey: string,
  ): Promise<
    | { found: true; booking: BookingResult }
    | { found: false }
    | { found: "unknown" }
  >;

  /** Only called before pickup. Must throw when the courier refuses. */
  cancel(providerShipmentId: string): Promise<{ cancelled: boolean; reason?: string }>;
}
