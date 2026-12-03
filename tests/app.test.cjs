const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const appSource = fs.readFileSync(
  path.join(__dirname, "..", "script.js"),
  "utf8",
);
const htmlSource = fs.readFileSync(
  path.join(__dirname, "..", "index.html"),
  "utf8",
);

const collectText = (element) =>
  `${element.textContent}${element.children.map(collectText).join("")}`;

const collectTagNames = (element) => [
  element.tagName,
  ...element.children.flatMap(collectTagNames),
];

class FakeElement {
  constructor(tagName = "div") {
    this.tagName = tagName;
    this.children = [];
    this.attributes = {};
    this.listeners = {};
    this.className = "";
    this.textContent = "";
    this.value = "";
    this.disabled = false;
    this.hidden = false;
    this.classList = {
      toggle: (name, force) => {
        const names = new Set(this.className.split(/\s+/).filter(Boolean));
        if (force) {
          names.add(name);
        } else {
          names.delete(name);
        }
        this.className = [...names].join(" ");
      },
    };
  }

  addEventListener(name, callback) {
    this.listeners[name] = callback;
  }

  dispatch(name) {
    const event = {
      prevented: false,
      preventDefault() {
        this.prevented = true;
      },
    };
    this.listeners[name]?.(event);
    return event;
  }

  setAttribute(name, value) {
    this.attributes[name] = value;
  }

  removeAttribute(name) {
    delete this.attributes[name];
  }

  append(...elements) {
    this.children.push(...elements);
  }

  replaceChildren(...elements) {
    this.children = [...elements];
  }

  reset() {
    const elements = Object.values(this.elementsById || {});
    for (const element of elements) {
      if (element.id === "transaction-amount" || element.id === "transaction-note") {
        element.value = "";
      } else if (element.id === "transaction-type") {
        element.value = "Expense";
      }
    }
  }

  get innerHTML() {
    return this.children.map((child) => child.innerHTML || child.textContent).join("");
  }
}

const createStorage = (seed = {}, options = {}) => {
  const values = new Map(Object.entries(seed));
  return {
    values,
    getItem(key) {
      if (options.failReads) {
        throw new Error("storage read denied");
      }
      return values.has(key) ? values.get(key) : null;
    },
    setItem(key, value) {
      if (options.failWrites) {
        throw new Error("storage quota exceeded");
      }
      values.set(key, String(value));
    },
  };
};

const createApp = (storage = createStorage()) => {
  const ids = [
    "transaction-date",
    "transaction-form",
    "transaction-type",
    "transaction-amount",
    "transaction-note",
    "transaction-history",
    "empty-state",
    "balance-amount",
    "save-transaction",
    "form-error",
    "save-status",
    "load-error",
    "retry-load",
    "history-filter",
    "transaction-filter",
    "filtered-empty-state",
    "amount-error",
    "type-error",
    "date-error",
  ];
  const elements = Object.fromEntries(ids.map((id) => [id, new FakeElement()]));
  Object.entries(elements).forEach(([id, element]) => {
    element.id = id;
  });
  elements["transaction-form"].elementsById = elements;
  elements["transaction-type"].value = "Expense";

  let nextId = 1;
  const window = {
    localStorage: storage,
    crypto: {
      randomUUID: () => `test-${nextId++}`,
    },
  };
  const document = {
    getElementById: (id) => elements[id] || null,
    createElement: (tagName) => new FakeElement(tagName),
  };
  const context = vm.createContext({ window, document, console });
  vm.runInContext(
    `${appSource}\n;globalThis.__appTest = {
      parseAmountToPaise,
      formatINR,
      calculateAvailableBalance,
      getLocalDateString,
      formatTransactionDate,
      isValidTransactionDate,
      validateTransaction,
      filterTransactionsByType,
      transactionRepository
    };`,
    context,
    { filename: "script.js" },
  );

  return { context, elements, storage };
};

const transactionsFrom = (storage) =>
  JSON.parse(storage.values.get("transactions")).transactions;

test("integration: index.html exposes every required app control and local asset", () => {
  assert.match(htmlSource, /Unnathi's Vidyarthi Khataa/);

  for (const id of [
    "transaction-date",
    "transaction-form",
    "transaction-type",
    "transaction-amount",
    "transaction-note",
    "transaction-history",
    "empty-state",
    "balance-amount",
    "save-transaction",
    "form-error",
    "save-status",
    "load-error",
    "retry-load",
    "history-filter",
    "transaction-filter",
    "filtered-empty-state",
    "amount-error",
    "type-error",
    "date-error",
  ]) {
    assert.match(htmlSource, new RegExp(`\\bid="${id}"`), `missing #${id}`);
  }

  assert.match(htmlSource, /<form\b[^>]*id="transaction-form"/);
  assert.match(htmlSource, /<button\b[^>]*id="save-transaction"[^>]*type="submit"/);
  assert.match(htmlSource, /<link\b[^>]*href="styles\.css"/);
  assert.match(htmlSource, /<script\b[^>]*src="script\.js"/);
  assert.doesNotMatch(htmlSource, /id="(?:budget|expense-title|edit|delete)[^"]*"/i);
});

test("unit: amount parsing accepts positive INR cents and rejects invalid precision", () => {
  const { context } = createApp();
  const { parseAmountToPaise } = context.__appTest;

  assert.equal(parseAmountToPaise("0.01"), 1);
  assert.equal(parseAmountToPaise("12.30"), 1230);
  assert.equal(parseAmountToPaise(".5"), 50);
  for (const invalid of ["", "0", "-1", "abc", "1.234", "90071992547409.92"]) {
    assert.equal(parseAmountToPaise(invalid), null, `expected ${invalid} to reject`);
  }
});

test("unit: balance starts at INR 100 and applies integer-paise entries", () => {
  const { context } = createApp();
  const { calculateAvailableBalance, formatINR } = context.__appTest;
  const transactions = [
    { type: "Money Received", amountInPaise: 10050 },
    { type: "Expense", amountInPaise: 2525 },
  ];

  assert.equal(calculateAvailableBalance([]), 10000);
  assert.equal(
    calculateAvailableBalance([{ type: "Expense", amountInPaise: 1234 }]),
    8766,
  );
  assert.equal(
    calculateAvailableBalance([{ type: "Money Received", amountInPaise: 1234 }]),
    11234,
  );
  assert.equal(calculateAvailableBalance(transactions), 17525);
  assert.equal(
    calculateAvailableBalance([{ type: "Expense", amountInPaise: 101234 }]),
    -91234,
  );
  assert.throws(
    () =>
      calculateAvailableBalance([
        { type: "Money Received", amountInPaise: Number.MAX_SAFE_INTEGER },
      ]),
    /available balance is outside the supported range/i,
  );
  assert.equal(formatINR(0), "₹0.00");
  assert.equal(formatINR(7525), "₹75.25");
  assert.equal(formatINR(-100001), "-₹1,000.01");
});

test("unit: calendar dates validate leap days and display DD/MM/YYYY", () => {
  const { context } = createApp();
  const { formatTransactionDate, getLocalDateString, isValidTransactionDate } =
    context.__appTest;

  assert.equal(isValidTransactionDate("2024-02-29"), true);
  assert.equal(isValidTransactionDate("2023-02-29"), false);
  assert.equal(isValidTransactionDate("2026-13-01"), false);
  assert.equal(formatTransactionDate("2026-10-14"), "14/10/2026");
  assert.equal(getLocalDateString(new Date(2026, 9, 14)), "2026-10-14");
});

test("unit: validation identifies amount, type, and date errors", () => {
  const { context } = createApp();
  const { validateTransaction } = context.__appTest;
  const result = validateTransaction({
    amount: "1.234",
    type: "Credit",
    date: "2023-02-29",
  });

  assert.equal(result.isValid, false);
  assert.deepEqual(Object.keys(result.errors).sort(), ["amount", "date", "type"]);
});

test("unit: legacy migration maps whole and fractional rupees without rounding", () => {
  const storage = createStorage({
    budget: "9999",
    expenses: JSON.stringify([
      { title: "Whole", amount: 12 },
      { title: "Paise", amount: 12.34 },
    ]),
  });
  const { context } = createApp(storage);

  const migrated = context.__appTest.transactionRepository.load();
  assert.deepEqual(
    JSON.parse(JSON.stringify(migrated)).map(({ amountInPaise, type, note }) => ({
      amountInPaise,
      type,
      note,
    })),
    [
      { amountInPaise: 1200, type: "Expense", note: "Whole" },
      { amountInPaise: 1234, type: "Expense", note: "Paise" },
    ],
  );
  assert.equal(storage.values.get("budget"), "9999");
  assert.equal(storage.values.get("expenses"), JSON.stringify([
    { title: "Whole", amount: 12 },
    { title: "Paise", amount: 12.34 },
  ]));
  assert.equal(context.__appTest.transactionRepository.load().length, 2);
});

test("unit: malformed legacy input does not partially write migrated transactions", () => {
  const originalExpenses = JSON.stringify([
    { title: "Valid", amount: 10.25 },
    { title: "Invalid", amount: 0 },
  ]);
  const storage = createStorage({ budget: "450", expenses: originalExpenses });
  const { context } = createApp(storage);

  assert.throws(() => context.__appTest.transactionRepository.load(), /legacy expense 2/i);
  assert.equal(storage.values.has("transactions"), false);
  assert.equal(storage.values.get("expenses"), originalExpenses);
  assert.equal(storage.values.get("budget"), "450");
});

test("integration: empty app loads; saving transaction persists, renders, and updates balance", () => {
  const storage = createStorage();
  const { elements } = createApp(storage);

  assert.equal(elements["balance-amount"].textContent, "₹100.00");
  assert.equal(elements["balance-amount"].hidden, false);
  assert.equal(elements["empty-state"].hidden, false);
  assert.equal(elements["save-transaction"].disabled, false);

  elements["transaction-amount"].value = "12.34";
  elements["transaction-date"].value = "2026-10-14";
  elements["transaction-note"].value = "Lunch";
  const event = elements["transaction-form"].dispatch("submit");

  assert.equal(event.prevented, true);
  assert.equal(elements["save-status"].textContent, "Transaction added.");
  assert.equal(elements["balance-amount"].textContent, "₹87.66");
  assert.equal(elements["empty-state"].hidden, true);
  assert.equal(transactionsFrom(storage).length, 1);
  const history = collectText(elements["transaction-history"]);
  assert.equal(history.includes("Expense"), true);
  assert.equal(history.includes("₹12.34"), true);
  assert.equal(history.includes("14/10/2026"), true);
  assert.equal(history.includes("Lunch"), true);
});

test("integration: invalid submission shows field feedback and does not persist", () => {
  const storage = createStorage();
  const { elements } = createApp(storage);
  elements["transaction-amount"].value = "0";
  elements["transaction-date"].value = "2026-10-14";

  elements["transaction-form"].dispatch("submit");

  assert.equal(elements["amount-error"].textContent.length > 0, true);
  assert.equal(elements["transaction-amount"].attributes["aria-invalid"], "true");
  assert.equal(transactionsFrom(storage).length, 0);
});

test("integration: reload restores saved records without changing balance", () => {
  const storage = createStorage();
  let app = createApp(storage);
  app.elements["transaction-amount"].value = "100.50";
  app.elements["transaction-type"].value = "Money Received";
  app.elements["transaction-date"].value = "2026-10-14";
  app.elements["transaction-form"].dispatch("submit");

  assert.equal(app.elements["balance-amount"].textContent, "₹200.50");
  app.elements["transaction-amount"].value = "12.34";
  app.elements["transaction-type"].value = "Expense";
  app.elements["transaction-date"].value = "2026-10-14";
  app.elements["transaction-note"].value = "Lunch";
  app.elements["transaction-form"].dispatch("submit");
  assert.equal(app.elements["balance-amount"].textContent, "₹188.16");

  app = createApp(storage);
  assert.equal(app.elements["balance-amount"].textContent, "₹188.16");
  assert.equal(app.elements["empty-state"].hidden, true);
  assert.equal(transactionsFrom(storage).length, 2);
  const history = collectText(app.elements["transaction-history"]);
  assert.equal(history.includes("Money Received"), true);
  assert.equal(history.includes("₹100.50"), true);
  assert.equal(history.includes("Expense"), true);
  assert.equal(history.includes("₹12.34"), true);
  assert.equal(history.includes("14/10/2026"), true);
  assert.equal(history.includes("Lunch"), true);
});

test("integration: markup-like notes are rendered as literal text", () => {
  const storage = createStorage();
  const { elements } = createApp(storage);
  const noteValue = "<img src=x onerror=alert(1)>";

  elements["transaction-amount"].value = "1";
  elements["transaction-date"].value = "2026-10-14";
  elements["transaction-note"].value = noteValue;
  elements["transaction-form"].dispatch("submit");

  const history = elements["transaction-history"];
  assert.equal(collectText(history).includes(noteValue), true);
  assert.equal(collectTagNames(history).includes("img"), false);
});

test("integration: failed save preserves form, state, and no-success feedback", () => {
  const initialEnvelope = JSON.stringify({ schemaVersion: 1, transactions: [] });
  const storage = createStorage(
    { transactions: initialEnvelope },
    { failWrites: true },
  );
  const { elements } = createApp(storage);
  elements["transaction-amount"].value = "5.25";
  elements["transaction-date"].value = "2026-10-14";
  elements["transaction-note"].value = "Keep this";

  elements["transaction-form"].dispatch("submit");

  assert.match(elements["form-error"].textContent, /could not be saved/i);
  assert.equal(elements["save-status"].textContent, "");
  assert.equal(elements["transaction-amount"].value, "5.25");
  assert.equal(elements["transaction-note"].value, "Keep this");
  assert.equal(elements["balance-amount"].textContent, "₹100.00");
  assert.equal(storage.values.get("transactions"), initialEnvelope);
});

test("integration: corrupt storage shows an error, hides empty state, and disables submit", () => {
  const storage = createStorage({ transactions: "{bad json" });
  const { elements } = createApp(storage);

  assert.notEqual(elements["load-error"].textContent, "");
  assert.equal(elements["empty-state"].hidden, true);
  assert.equal(elements["balance-amount"].hidden, true);
  assert.equal(elements["save-transaction"].disabled, true);
  assert.equal(elements["retry-load"].className.includes("hide"), false);
});

test("integration: storage read failure is visible and retry loads after recovery", () => {
  const options = { failReads: true };
  const storage = createStorage({}, options);
  const { elements } = createApp(storage);

  assert.notEqual(elements["load-error"].textContent, "");
  assert.equal(elements["balance-amount"].hidden, true);
  assert.equal(elements["save-transaction"].disabled, true);

  options.failReads = false;
  elements["retry-load"].dispatch("click");

  assert.equal(elements["load-error"].className.includes("hide"), true);
  assert.equal(elements["balance-amount"].textContent, "₹100.00");
  assert.equal(elements["save-transaction"].disabled, false);
  assert.equal(elements["empty-state"].hidden, false);
});

test("integration: unsafe legacy value blocks migration without altering source keys", () => {
  const expenses = JSON.stringify([
    { title: "First", amount: 12.34 },
    { title: "Bad precision", amount: 2.345 },
  ]);
  const storage = createStorage({ budget: "800", expenses });
  const { elements } = createApp(storage);

  assert.notEqual(elements["load-error"].textContent, "");
  assert.equal(storage.values.has("transactions"), false);
  assert.equal(storage.values.get("expenses"), expenses);
  assert.equal(storage.values.get("budget"), "800");
});

const seedEnvelope = (transactions) =>
  JSON.stringify({ schemaVersion: 1, transactions });

test("integration: history filter markup offers exactly All, Income, Expenses with All first", () => {
  const selectMatch = htmlSource.match(
    /<select\b[^>]*id="transaction-filter"[\s\S]*?<\/select>/,
  );
  assert.ok(selectMatch, "missing #transaction-filter select");
  const optionValues = [...selectMatch[0].matchAll(/<option\s+value="([^"]*)"/g)].map(
    (match) => match[1],
  );
  assert.deepEqual(optionValues, ["all", "income", "expenses"]);
  assert.match(htmlSource, /<label\b[^>]*for="transaction-filter"/);
  assert.match(
    htmlSource,
    /<p\b[^>]*id="filtered-empty-state"[^>]*hidden[^>]*>No transactions match this filter\.<\/p>/,
  );
});

test("unit: filterTransactionsByType maps tokens, preserves order, and never mutates", () => {
  const { context } = createApp();
  const { filterTransactionsByType } = context.__appTest;
  const transactions = [
    { id: "t1", type: "Expense", amountInPaise: 100 },
    { id: "t2", type: "Money Received", amountInPaise: 200 },
    { id: "t3", type: "Expense", amountInPaise: 300 },
    { id: "t4", type: "Money Received", amountInPaise: 400 },
  ];
  const snapshot = JSON.parse(JSON.stringify(transactions));
  const idsOf = (list) => list.map(({ id }) => id);

  assert.deepEqual(idsOf(filterTransactionsByType(transactions, "income")), [
    "t2",
    "t4",
  ]);
  assert.equal(
    filterTransactionsByType(transactions, "income").every(
      ({ type }) => type === "Money Received",
    ),
    true,
  );
  assert.deepEqual(idsOf(filterTransactionsByType(transactions, "expenses")), [
    "t1",
    "t3",
  ]);
  assert.equal(
    filterTransactionsByType(transactions, "expenses").every(
      ({ type }) => type === "Expense",
    ),
    true,
  );
  assert.deepEqual(idsOf(filterTransactionsByType(transactions, "all")), [
    "t1",
    "t2",
    "t3",
    "t4",
  ]);
  assert.deepEqual(idsOf(filterTransactionsByType(transactions, "bogus")), [
    "t1",
    "t2",
    "t3",
    "t4",
  ]);
  assert.deepEqual(idsOf(filterTransactionsByType(transactions, "")), [
    "t1",
    "t2",
    "t3",
    "t4",
  ]);
  // CR-001: tampered prototype-key tokens must fall back to "show all" (AD-02).
  assert.deepEqual(idsOf(filterTransactionsByType(transactions, "constructor")), [
    "t1",
    "t2",
    "t3",
    "t4",
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(transactions)), snapshot);
});

test("integration: filter selections render only matching items, keep balance, and never write storage", () => {
  const storage = createStorage({
    transactions: seedEnvelope([
      { id: "t1", type: "Expense", amountInPaise: 1234, date: "2026-10-14", note: "Lunch" },
      { id: "t2", type: "Money Received", amountInPaise: 10050, date: "2026-10-15", note: "Pocket money" },
      { id: "t3", type: "Expense", amountInPaise: 500, date: "2026-10-16", note: "Snacks" },
    ]),
  });
  const { elements } = createApp(storage);
  const filter = elements["transaction-filter"];
  const storedBefore = storage.values.get("transactions");
  const balanceBefore = elements["balance-amount"].textContent;

  assert.equal(balanceBefore, "₹183.16");
  let history = collectText(elements["transaction-history"]);
  assert.equal(history.includes("Lunch"), true);
  assert.equal(history.includes("Pocket money"), true);

  filter.value = "income";
  filter.dispatch("change");
  history = collectText(elements["transaction-history"]);
  assert.equal(history.includes("Pocket money"), true);
  assert.equal(history.includes("Lunch"), false);
  assert.equal(history.includes("Snacks"), false);
  assert.equal(elements["balance-amount"].textContent, balanceBefore);
  assert.equal(elements["empty-state"].hidden, true);
  assert.equal(elements["filtered-empty-state"].hidden, true);

  filter.value = "expenses";
  filter.dispatch("change");
  history = collectText(elements["transaction-history"]);
  assert.equal(history.includes("Lunch"), true);
  assert.equal(history.includes("Snacks"), true);
  assert.equal(history.includes("Pocket money"), false);
  assert.equal(elements["balance-amount"].textContent, balanceBefore);

  filter.value = "all";
  filter.dispatch("change");
  const list = elements["transaction-history"].children[0];
  assert.equal(list.children.length, 3);
  assert.deepEqual(
    list.children.map((item) => collectText(item).includes("Lunch")),
    [true, false, false],
  );
  assert.equal(collectText(list.children[1]).includes("Pocket money"), true);
  assert.equal(collectText(list.children[2]).includes("Snacks"), true);
  assert.equal(elements["balance-amount"].textContent, balanceBefore);
  assert.equal(storage.values.get("transactions"), storedBefore);
});

test("integration: filter with zero matches shows the filtered-empty message and no items", () => {
  const storage = createStorage({
    transactions: seedEnvelope([
      { id: "t1", type: "Expense", amountInPaise: 1234, date: "2026-10-14" },
    ]),
  });
  const { elements } = createApp(storage);
  const filter = elements["transaction-filter"];

  filter.value = "income";
  filter.dispatch("change");

  assert.equal(elements["filtered-empty-state"].hidden, false);
  assert.equal(elements["empty-state"].hidden, true);
  assert.equal(elements["transaction-history"].children[0].children.length, 0);
});

test("integration: truly empty history keeps the existing empty state, not the filtered message", () => {
  const { elements } = createApp(createStorage());

  assert.equal(elements["empty-state"].hidden, false);
  assert.equal(elements["filtered-empty-state"].hidden, true);
});

test("integration: adding a non-matching transaction keeps the filter and hides the new item", () => {
  const storage = createStorage({
    transactions: seedEnvelope([
      { id: "t1", type: "Money Received", amountInPaise: 10050, date: "2026-10-14", note: "Pocket money" },
    ]),
  });
  const { elements } = createApp(storage);
  const filter = elements["transaction-filter"];

  filter.value = "income";
  filter.dispatch("change");

  elements["transaction-amount"].value = "12.34";
  elements["transaction-type"].value = "Expense";
  elements["transaction-date"].value = "2026-10-15";
  elements["transaction-note"].value = "Lunch";
  elements["transaction-form"].dispatch("submit");

  assert.equal(elements["save-status"].textContent, "Transaction added.");
  assert.equal(filter.value, "income");
  assert.equal(transactionsFrom(storage).length, 2);
  assert.equal(elements["balance-amount"].textContent, "₹188.16");
  const history = collectText(elements["transaction-history"]);
  assert.equal(history.includes("Pocket money"), true);
  assert.equal(history.includes("Lunch"), false);
});

test("integration: corrupt storage startup hides and disables the filter beside the error UI", () => {
  const storage = createStorage({ transactions: "{bad json" });
  const { elements } = createApp(storage);

  assert.notEqual(elements["load-error"].textContent, "");
  assert.equal(elements["retry-load"].className.includes("hide"), false);
  assert.equal(elements["history-filter"].className.includes("hide"), true);
  assert.equal(elements["transaction-filter"].disabled, true);
});

test("integration: load failure guards filter changes; retry restores the filter keeping selection", () => {
  const options = { failReads: true };
  const storage = createStorage({}, options);
  const { elements } = createApp(storage);
  const filter = elements["transaction-filter"];

  assert.notEqual(elements["load-error"].textContent, "");
  assert.equal(elements["history-filter"].className.includes("hide"), true);
  assert.equal(filter.disabled, true);

  filter.value = "income";
  filter.dispatch("change");
  assert.equal(elements["balance-amount"].hidden, true);

  options.failReads = false;
  elements["retry-load"].dispatch("click");

  assert.equal(elements["load-error"].className.includes("hide"), true);
  assert.equal(elements["history-filter"].className.includes("hide"), false);
  assert.equal(filter.disabled, false);
  assert.equal(filter.value, "income");
  assert.equal(elements["balance-amount"].textContent, "₹100.00");
  assert.equal(elements["save-transaction"].disabled, false);
});
