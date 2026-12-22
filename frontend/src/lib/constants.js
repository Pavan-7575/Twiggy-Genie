export const SUPPORTED_CITIES = [
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Pune',
  'Chennai',
];

export const DIET_OPTIONS = [
  { value: 'veg', label: 'Vegetarian' },
  { value: 'jain', label: 'Jain' },
  { value: 'eggetarian', label: 'Eggetarian' },
  { value: 'nonveg', label: 'Non-Veg' },
];

export const CANONICAL_ALLERGENS = [
  { value: 'peanut', label: 'Peanut' },
  { value: 'tree_nut', label: 'Tree nut' },
  { value: 'gluten', label: 'Gluten' },
  { value: 'soy', label: 'Soy' },
  { value: 'dairy', label: 'Dairy' },
  { value: 'egg', label: 'Egg' },
  { value: 'shellfish', label: 'Shellfish' },
];

export const MCP_TOOLS = [
  { name: 'search_restaurants', kind: 'read' },
  { name: 'get_menu', kind: 'read' },
  { name: 'add_to_cart', kind: 'write' },
  { name: 'view_cart', kind: 'read' },
  { name: 'preview_order', kind: 'read' },
  { name: 'place_order', kind: 'write' },
  { name: 'track_order', kind: 'read' },
  { name: 'cancel_order', kind: 'write' },
];

export const ORDER_STEPS = [
  { status: 'PLACED', label: 'Order Placed' },
  { status: 'ACCEPTED', label: 'Restaurant Accepted' },
  { status: 'PREPARING', label: 'Preparing' },
  { status: 'OUT_FOR_DELIVERY', label: 'Out for Delivery' },
  { status: 'DELIVERED', label: 'Delivered' },
];

export const CANCELLABLE_STATUSES = new Set(['PLACED', 'ACCEPTED']);

export const HIGH_VALUE_THRESHOLD_INR = 2000;

export const DEFAULT_ALLERGEN_DISCLAIMER =
  'Allergen filtering uses only the structured allergen tags in the catalog dataset. It cannot guarantee zero cross-contamination or unlisted ingredients.';

export const QUICK_PROMPTS = [
  'Find a spicy veg dinner under ₹400 with no peanut',
  'Mere city mein ek mild Jain meal dhoondho',
  'Show highly rated open restaurants near me',
  'What is in my cart right now?',
  'Track my latest order',
];

export const EVAL_TOKEN_STORAGE_KEY = 'twiggy_genie_eval_session_v1';
export const VOICE_TTS_STORAGE_KEY = 'twiggy_genie_tts_enabled_v1';
