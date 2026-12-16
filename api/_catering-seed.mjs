// ============================================================================
// Oat Bros catering — STARTING DATA (seeded into the database on first run).
//
// EVERYTHING HERE IS A PLACEHOLDER. Prices, pack sizes, minimums, hours,
// zones, fees and capacities were not supplied and must be confirmed by the
// Oat Bros team. After first deploy, edit them in the admin
// (/catering-admin.html) — the database copy is the source of truth; this
// file is only used to seed an empty database.
//
// Money is stored in cents (NZD, GST-inclusive).
// ============================================================================

export const SEED_SETTINGS = {
  currency: 'NZD',
  gstRate: 0.15,
  pricesIncludeGst: true,
  // Shown on the storefront while true. Turn off once prices are final.
  showPlaceholderBanner: true,
  orderingEnabled: true,
  maxDaysAhead: 60,
  checkoutHoldMinutes: 30, // slot is held this long while the customer pays
  // NZ public holidays 2026–2027 (national). Check regional anniversary days.
  publicHolidays: [
    '2026-12-25', '2026-12-28',
    '2027-01-01', '2027-01-04', '2027-02-08', '2027-03-26', '2027-03-29',
    '2027-04-26', '2027-06-07', '2027-07-09', '2027-10-25', '2027-12-27', '2027-12-28',
  ],
  locations: [
    {
      id: 'auckland',
      name: 'Auckland',
      storeName: 'Oat Bros Grey Lynn',
      address: '37 Ariki St, Grey Lynn, Auckland',
      active: true,
      notifyEmails: ['hello@oatbros.com'], // PLACEHOLDER — who gets new-order emails
      closedDates: [], // extra store closures, 'YYYY-MM-DD'
      capacity: { perSlotOrders: 3, perSlotUnits: 150, perDayOrders: 12, perDayUnits: 600 },
      collection: {
        enabled: true,
        pickupPoint: '37 Ariki St, Grey Lynn — ask at the counter',
        hours: { mon: [['07:00', '11:00']], tue: [['07:00', '11:00']], wed: [['07:00', '11:00']], thu: [['07:00', '11:00']], fri: [['07:00', '11:00']], sat: [['07:30', '11:00']], sun: [] },
        slotMinutes: 30,
        leadTimeHours: 24,
        cutoff: { daysBefore: 1, time: '14:00' }, // order by 2pm the day before
        minOrderCents: 6000,
      },
      delivery: {
        enabled: true,
        hours: { mon: [['07:00', '10:30']], tue: [['07:00', '10:30']], wed: [['07:00', '10:30']], thu: [['07:00', '10:30']], fri: [['07:00', '10:30']], sat: [], sun: [] },
        slotMinutes: 30,
        leadTimeHours: 24,
        cutoff: { daysBefore: 1, time: '14:00' },
        minOrderCents: 15000,
        zones: [
          { id: 'akl-central', name: 'Central Auckland', feeCents: 1500, freeOverCents: 50000, minOrderCents: 15000,
            postcodes: ['1010', '1011', '1021', '1022', '1023', '1024', '1025', '1050', '1051', '1052', '1071'] },
          { id: 'akl-inner', name: 'Inner suburbs', feeCents: 2500, freeOverCents: 80000, minOrderCents: 20000,
            postcodes: ['0600', '0602', '0604', '0610', '0612', '0626', '0627', '0629', '1026', '1041', '1042', '1060', '1061', '1072', '0620', '0622', '0624'] },
        ],
      },
    },
    {
      id: 'hamilton',
      name: 'Hamilton',
      storeName: 'Oat Bros Hamilton East',
      address: '401 Grey St, Hamilton East, Hamilton',
      active: true,
      notifyEmails: ['hello@oatbros.com'],
      closedDates: [],
      capacity: { perSlotOrders: 2, perSlotUnits: 100, perDayOrders: 8, perDayUnits: 400 },
      collection: {
        enabled: true,
        pickupPoint: '401 Grey St, Hamilton East — ask at the counter',
        hours: { mon: [['07:00', '11:00']], tue: [['07:00', '11:00']], wed: [['07:00', '11:00']], thu: [['07:00', '11:00']], fri: [['07:00', '11:00']], sat: [['07:30', '11:00']], sun: [] },
        slotMinutes: 30,
        leadTimeHours: 24,
        cutoff: { daysBefore: 1, time: '14:00' },
        minOrderCents: 6000,
      },
      delivery: {
        enabled: true,
        hours: { mon: [['07:00', '10:30']], tue: [['07:00', '10:30']], wed: [['07:00', '10:30']], thu: [['07:00', '10:30']], fri: [['07:00', '10:30']], sat: [], sun: [] },
        slotMinutes: 30,
        leadTimeHours: 24,
        cutoff: { daysBefore: 1, time: '14:00' },
        minOrderCents: 15000,
        zones: [
          { id: 'ham-central', name: 'Hamilton', feeCents: 1200, freeOverCents: 40000, minOrderCents: 15000,
            postcodes: ['3200', '3204', '3206', '3210', '3214', '3216', '3218'] },
        ],
      },
    },
  ],
};

const IMG_BOWLS = '/oat-bros-catering-bowls.jpg';
const IMG_BOWL = '/oat-bros-bowl-2.jpg';

const toppingExtras = {
  id: 'extras', name: 'Extras', type: 'multi', required: false, min: 0, max: 3,
  options: [
    { id: 'extra-nut-butter', name: 'Extra peanut butter', priceDeltaCents: 100 },
    { id: 'extra-seasonal-fruit', name: 'Extra seasonal fruit', priceDeltaCents: 150 },
    { id: 'extra-granola', name: 'House granola crunch', priceDeltaCents: 100 },
  ],
};
const milkChoice = {
  id: 'base', name: 'Oat base', type: 'single', required: true, min: 1, max: 1,
  options: [
    { id: 'base-water', name: 'Classic (sea salt + water)', priceDeltaCents: 0 },
    { id: 'base-oatmilk', name: 'Oat milk', priceDeltaCents: 50 },
    { id: 'base-dairy', name: 'Dairy milk', priceDeltaCents: 50 },
  ],
};

const p = (o) => ({
  available: true, locations: ['auckland', 'hamilton'], minQty: 1, qtyStep: 1, maxQty: 500,
  packSize: 1, dietary: [], allergens: [], optionGroups: [], image: null, placeholder: true, ...o,
});

export const SEED_MENU = {
  categories: [
    { id: 'overnight-oats', name: 'Overnight Oats', active: true },
    { id: 'hot-porridge', name: 'Hot Porridge', active: true },
    { id: 'protein-oats', name: 'Protein Oats', active: true },
    { id: 'chia', name: 'Chia Puddings', active: true },
    { id: 'bundles', name: 'Catering Bundles', active: true },
    { id: 'extras', name: 'Extras & Toppings', active: true },
    { id: 'drinks', name: 'Drinks', active: true },
  ],
  products: [
    // Overnight oats
    p({ id: 'strawberry-matcha-oats', categoryId: 'overnight-oats', name: 'Strawberry Matcha Oats',
      description: 'Overnight oats with ceremonial matcha, strawberry compote and toasted coconut.',
      priceCents: 1000, unitLabel: 'per pot', serves: 'Serves 1', minQty: 6, dietary: ['V'], allergens: ['Gluten (oats)'], image: IMG_BOWL, optionGroups: [toppingExtras] }),
    p({ id: 'pb-banana-overnight', categoryId: 'overnight-oats', name: 'PB & Banana Overnight Oats',
      description: 'South Island oats soaked overnight with peanut butter, banana and cacao nibs.',
      priceCents: 950, unitLabel: 'per pot', serves: 'Serves 1', minQty: 6, dietary: ['VG'], allergens: ['Peanuts', 'Gluten (oats)'], optionGroups: [toppingExtras] }),
    // Hot porridge
    p({ id: 'lemon-curd-porridge', categoryId: 'hot-porridge', name: 'Lemon Curd Porridge',
      description: 'Hot porridge with house lemon curd, berries and crunchy oat crumble.',
      priceCents: 1200, unitLabel: 'per bowl', serves: 'Serves 1', minQty: 6, dietary: ['V'], allergens: ['Egg', 'Dairy', 'Gluten (oats)'], image: IMG_BOWLS, optionGroups: [milkChoice, toppingExtras] }),
    p({ id: 'black-doris-plum-porridge', categoryId: 'hot-porridge', name: 'Black Doris Plum Porridge',
      description: 'Hot porridge with spiced Black Doris plums, yoghurt and toasted almonds.',
      priceCents: 1200, unitLabel: 'per bowl', serves: 'Serves 1', minQty: 6, dietary: ['V'], allergens: ['Dairy', 'Tree nuts', 'Gluten (oats)'], optionGroups: [milkChoice, toppingExtras] }),
    p({ id: 'poached-pear-porridge', categoryId: 'hot-porridge', name: 'Poached Pear Porridge',
      description: 'Hot porridge with vanilla-poached pear, cinnamon and maple pecans.',
      priceCents: 1200, unitLabel: 'per bowl', serves: 'Serves 1', minQty: 6, dietary: ['VG'], allergens: ['Tree nuts', 'Gluten (oats)'], optionGroups: [milkChoice, toppingExtras] }),
    // Protein
    p({ id: 'choc-protein-oats', categoryId: 'protein-oats', name: 'Choc Protein Oats',
      description: 'Overnight oats with whey protein, cacao and peanut butter. Around 30g protein.',
      priceCents: 1300, unitLabel: 'per pot', serves: 'Serves 1', minQty: 6, dietary: ['V'], allergens: ['Dairy', 'Peanuts', 'Gluten (oats)'] }),
    p({ id: 'assorted-protein-box', categoryId: 'protein-oats', name: 'Assorted Protein Oats Box',
      description: 'A mixed box of our protein overnight oats. Flavours rotate with the season.',
      priceCents: 12000, unitLabel: 'per box', serves: 'Box of 10', packSize: 10, dietary: ['V'], allergens: ['Dairy', 'Peanuts', 'Gluten (oats)'] }),
    // Chia
    p({ id: 'coconut-mango-chia', categoryId: 'chia', name: 'Coconut Mango Chia Pudding',
      description: 'Chia soaked in coconut milk with mango, passionfruit and toasted coconut.',
      priceCents: 900, unitLabel: 'per pot', serves: 'Serves 1', minQty: 6, dietary: ['VG', 'GF'], allergens: [] }),
    // Bundles
    p({ id: 'assorted-overnight-box', categoryId: 'bundles', name: 'Assorted Overnight Oats Box',
      description: 'Ten overnight oats pots in a mix of our current flavours. Great for team mornings.',
      priceCents: 9500, unitLabel: 'per box', serves: 'Box of 10', packSize: 10, dietary: ['V'], allergens: ['Gluten (oats)', 'May contain nuts'], image: IMG_BOWLS,
      optionGroups: [{ id: 'dietary-mix', name: 'Dietary mix', type: 'single', required: true, min: 1, max: 1,
        options: [{ id: 'mix-standard', name: 'Standard mix', priceDeltaCents: 0 }, { id: 'mix-vegan', name: 'All vegan', priceDeltaCents: 0 }, { id: 'mix-nutfree', name: 'All nut-free', priceDeltaCents: 500 }] }] }),
    p({ id: 'office-breakfast-bundle', categoryId: 'bundles', name: 'Office Breakfast Bundle',
      description: 'Hot porridge bar for the team: porridge, three toppings, fruit and cold brew. Serves 10.',
      priceCents: 18500, unitLabel: 'per bundle', serves: 'Serves 10', packSize: 10, dietary: ['V'], allergens: ['Dairy', 'Tree nuts', 'Gluten (oats)'], image: IMG_BOWLS,
      optionGroups: [{ id: 'bundle-drinks', name: 'Add drinks', type: 'single', required: true, min: 1, max: 1,
        options: [{ id: 'drinks-none', name: 'No drinks', priceDeltaCents: 0 }, { id: 'drinks-coldbrew', name: 'Cold brew for 10', priceDeltaCents: 4500 }] }] }),
    // Extras
    p({ id: 'topping-tub', categoryId: 'extras', name: 'Seasonal Topping Tub',
      description: 'A share tub of our house seasonal topping. Serves about 10 bowls.',
      priceCents: 1800, unitLabel: 'per tub', serves: 'Serves 10', dietary: ['VG'], allergens: [] }),
    p({ id: 'granola-tub', categoryId: 'extras', name: 'House Granola Crunch Tub',
      description: 'Maple-toasted oats, seeds and coconut. Serves about 10 bowls.',
      priceCents: 1500, unitLabel: 'per tub', serves: 'Serves 10', dietary: ['VG'], allergens: ['Gluten (oats)'] }),
    // Drinks
    p({ id: 'cold-brew-1l', categoryId: 'drinks', name: 'Cold Brew Coffee (1L)',
      description: 'Coffee Supreme cold brew. Serves about 4.',
      priceCents: 2200, unitLabel: 'per litre', serves: 'Serves 4', dietary: ['VG', 'GF'], allergens: [] }),
    p({ id: 'orange-juice-1l', categoryId: 'drinks', name: 'Fresh Orange Juice (1L)',
      description: 'Freshly squeezed. Serves about 4.',
      priceCents: 1600, unitLabel: 'per litre', serves: 'Serves 4', dietary: ['VG', 'GF'], allergens: [] }),
  ],
};
