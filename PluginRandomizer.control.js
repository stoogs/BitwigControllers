loadAPI(17);

host.defineController(
  "Stoogs",
  "PluginRandomizer",
  "1.6.0",
  "a3f7c912-84d1-4e6b-b50a-7e2d19f6c8b3",
  "Stoogs"
);
host.defineMidiPorts(0, 0);

var DIRECT_RESOLUTION = 10000;
var VOL_FLOOR = 0.6;
var ATTACK_CEIL = 0.3;
var NUDGE_PROBABILITY = 0.25;

var MAIN_CONTROL_KEYWORDS = [
  "cutoff", "resonance", "reso", "filter",
  "osc", "wave", "shape", "pitch", "tune", "detune", "unison", "pulse",
  "attack", "decay", "sustain", "release",
  "lfo", "rate", "depth", "speed",
  "mix",
  "drive", "noise", "saturat",
  "delay", "reverb", "chorus", "phaser", "flanger",
  "feedback", "wet", "dry",
  "pan", "spread", "glide", "portamento",
  "amount", "env", "freq"
];

var cursorDevice;
var remoteControls;

var rcParamValues = [];
var rcParamExists = [];
var rcParamNames = [];
var pageCount = 0;
var startPage = 0;

var directParamIds = [];
var directParamValues = {};
var directParamNames = {};

var isRandomizing = false;
var deviceName = "(none)";

var amountSetting;
var pagesSetting;
var nudgeSetting;
var mainOnlySetting;

function init() {
  var cursorTrack = host.createCursorTrack(
    "PluginRandomizer",
    "PluginRandomizer",
    0,
    0,
    true
  );
  cursorDevice = cursorTrack.createCursorDevice();
  remoteControls = cursorDevice.createCursorRemoteControlsPage(8);

  cursorDevice.name().markInterested();
  cursorDevice.name().addValueObserver(function (name) {
    deviceName = name;
    println("[Randomizer] Device: " + name);
  });

  // --- Remote Controls observers ---

  for (var i = 0; i < 8; i++) {
    rcParamValues[i] = 0;
    rcParamExists[i] = false;
    rcParamNames[i] = "";
    (function (idx) {
      var param = remoteControls.getParameter(idx);
      param.markInterested();
      param.value().markInterested();
      param.exists().markInterested();
      param.name().markInterested();
      param.value().addValueObserver(function (val) {
        rcParamValues[idx] = val;
      });
      param.exists().addValueObserver(function (exists) {
        rcParamExists[idx] = exists;
      });
      param.name().addValueObserver(function (name) {
        rcParamNames[idx] = name;
      });
    })(i);
  }

  remoteControls.pageNames().markInterested();
  remoteControls.selectedPageIndex().markInterested();

  remoteControls.pageNames().addValueObserver(function (names) {
    pageCount = names.length;
    println("[Randomizer] " + deviceName + ": " + pageCount + " RC page(s)");
  });

  remoteControls.selectedPageIndex().addValueObserver(function (idx) {
    if (!isRandomizing) {
      startPage = idx;
    }
  });

  // --- Direct Parameter observers (fallback for plugins without RC pages) ---

  cursorDevice.addDirectParameterIdObserver(function (ids) {
    directParamIds = [];
    directParamValues = {};
    directParamNames = {};
    for (var i = 0; i < ids.length; i++) {
      directParamIds.push(ids[i]);
      directParamValues[ids[i]] = 0;
    }
    println("[Randomizer] Direct params: " + ids.length + " for " + deviceName);
  });

  cursorDevice.addDirectParameterNormalizedValueObserver(function (id, value) {
    directParamValues[id] = value;
  });

  cursorDevice.addDirectParameterNameObserver(64, function (id, name) {
    directParamNames[id] = name;
  });

  // --- UI Settings ---

  var doc = host.getDocumentState();

  amountSetting = doc.getNumberSetting("Amount", "Randomizer", 0, 100, 1, "%", 50);
  pagesSetting = doc.getNumberSetting("Pages", "Randomizer", 1, 64, 1, "", 64);
  mainOnlySetting = doc.getEnumSetting("Main Controls Only", "Randomizer", ["Off", "On"], "Off");
  nudgeSetting = doc.getNumberSetting("Nudge %", "Nudge", 0, 10, 0.5, "%", 2);

  doc
    .getSignalSetting("Nudge", "Nudge", "NUDGE")
    .addSignalObserver(function () {
      beginNudge();
    });

  doc
    .getSignalSetting("Randomize", "Actions", "RANDOMIZE")
    .addSignalObserver(function () {
      beginRandomize(false);
    });

  doc
    .getSignalSetting("Full Random", "Actions", "FULL RANDOM")
    .addSignalObserver(function () {
      beginRandomize(true);
    });

  doc
    .getSignalSetting("Diagnose", "Debug", "PRINT STATE")
    .addSignalObserver(function () {
      diagnose();
    });

  println("[Randomizer] v1.6 ready.");
}

// --- Safety rules for specific parameter types ---

function clampForParam(val, name, id) {
  var n = (name || "").toLowerCase();
  var d = (id || "").toLowerCase();

  if (
    n.indexOf("volume") >= 0 ||
    n.indexOf("output") >= 0 ||
    n.indexOf("master") >= 0 ||
    n.indexOf("main level") >= 0 ||
    n.indexOf("main vol") >= 0 ||
    d.indexOf("volume") >= 0 ||
    d.indexOf("output") >= 0 ||
    d.indexOf("master") >= 0
  ) {
    val = Math.max(VOL_FLOOR, val);
  }

  if (
    n.indexOf("attack") >= 0 ||
    n.indexOf("atk") >= 0 ||
    d.indexOf("attack") >= 0 ||
    d.indexOf("atk") >= 0
  ) {
    val = Math.min(ATTACK_CEIL, val);
  }

  return val;
}

function isMainOnly() {
  return mainOnlySetting.get() === "On";
}

function isMainControl(name, id) {
  var n = (name || "").toLowerCase();
  var d = (id || "").toLowerCase();
  for (var i = 0; i < MAIN_CONTROL_KEYWORDS.length; i++) {
    var kw = MAIN_CONTROL_KEYWORDS[i];
    if (n.indexOf(kw) >= 0 || d.indexOf(kw) >= 0) return true;
  }
  return false;
}

function diagnose() {
  var dpKeys = directParamIds;
  println("=== RANDOMIZER DIAGNOSTICS ===");
  println("Device: " + deviceName);
  println("RC pages: " + pageCount);
  println("Direct params: " + dpKeys.length);
  println("Safety: vol floor=" + VOL_FLOOR + " atk ceil=" + ATTACK_CEIL);
  println("Main Controls Only: " + mainOnlySetting.get());
  println(
    "Amount: " +
      Math.round(amountSetting.get() * 100) +
      "% | Pages slider: " +
      denormPages()
  );
  println("--- RC params (current page) ---");
  for (var i = 0; i < 8; i++) {
    println(
      "  [" + i + "] " + rcParamNames[i] +
      " exists=" + rcParamExists[i] +
      " val=" + rcParamValues[i].toFixed(4)
    );
  }
  println("--- Direct params (" + dpKeys.length + " total) ---");
  var limit = Math.min(30, dpKeys.length);
  for (var i = 0; i < limit; i++) {
    var id = dpKeys[i];
    var v = directParamValues[id];
    var nm = directParamNames[id] || "";
    println(
      "  " + id + " (" + nm + ") = " + (v !== undefined ? v.toFixed(4) : "?")
    );
  }
  if (dpKeys.length > 30) {
    println("  ... and " + (dpKeys.length - 30) + " more");
  }
  println("==============================");
}

function denormPages() {
  return Math.round(1 + pagesSetting.get() * 63);
}

// --- Nudge entry point (subtle, sparse deviation) ---

function beginNudge() {
  if (isRandomizing) return;
  isRandomizing = true;

  var nudge = nudgeSetting.get() * 10;

  if (pageCount > 0) {
    beginRcNudge(nudge);
  } else {
    beginDirectNudge(nudge);
  }
}

function beginRcNudge(nudge) {
  var targetPages = denormPages();
  targetPages = Math.min(targetPages, pageCount);
  if (targetPages < 1) targetPages = 1;

  println(
    "[Randomizer] RC nudge: " + deviceName +
    " | " + nudge.toFixed(1) + "% | " + targetPages + " pages"
  );

  remoteControls.selectedPageIndex().set(0);
  host.scheduleTask(function () {
    walkRcNudgePages(0, targetPages, nudge);
  }, 200);
}

function walkRcNudgePages(current, total, nudge) {
  var hit = nudgeRcPage(nudge);
  if (hit > 0) {
    println("[Randomizer]   Nudge page " + current + ": " + hit + " params touched");
  }

  var next = current + 1;
  if (next < total) {
    remoteControls.selectNext();
    host.scheduleTask(function () {
      walkRcNudgePages(next, total, nudge);
    }, 200);
  } else {
    host.scheduleTask(function () {
      if (startPage >= 0) {
        remoteControls.selectedPageIndex().set(startPage);
      }
      isRandomizing = false;
      host.showPopupNotification("Nudge " + nudge.toFixed(1) + "% | " + deviceName);
      println("[Randomizer] Nudge done.");
    }, 50);
  }
}

function nudgeRcPage(nudge) {
  var count = 0;
  var mainOnly = isMainOnly();
  for (var i = 0; i < 8; i++) {
    if (!rcParamExists[i]) continue;
    if (mainOnly && !isMainControl(rcParamNames[i], "")) continue;
    if (Math.random() > NUDGE_PROBABILITY) continue;
    count++;
    var sign = Math.random() < 0.5 ? -1.0 : 1.0;
    var deviation = sign * Math.random() * (nudge / 100);
    var val = Math.min(1.0, Math.max(0.0, rcParamValues[i] + deviation));
    val = clampForParam(val, rcParamNames[i], "");
    remoteControls.getParameter(i).set(val);
  }
  return count;
}

function beginDirectNudge(nudge) {
  if (directParamIds.length === 0) {
    isRandomizing = false;
    host.showPopupNotification("No parameters found for " + deviceName);
    return;
  }

  var mainOnly = isMainOnly();
  var mTag = mainOnly ? " [MAIN ONLY]" : "";
  println(
    "[Randomizer] Direct nudge: " + deviceName +
    " | " + nudge.toFixed(1) + "% | " + directParamIds.length + " params" + mTag
  );

  var count = 0;
  var ups = 0;
  var downs = 0;
  for (var i = 0; i < directParamIds.length; i++) {
    var id = directParamIds[i];
    if (mainOnly && !isMainControl(directParamNames[id] || "", id)) continue;
    if (Math.random() > NUDGE_PROBABILITY) continue;
    var current = directParamValues[id] !== undefined ? directParamValues[id] : 0.5;
    var sign = Math.random() < 0.5 ? -1.0 : 1.0;
    var deviation = sign * Math.random() * (nudge / 100);
    if (sign > 0) ups++; else downs++;
    var val = Math.min(1.0, Math.max(0.0, current + deviation));
    val = clampForParam(val, directParamNames[id] || "", id);
    cursorDevice.setDirectParameterValueNormalized(
      id,
      val * (DIRECT_RESOLUTION - 1),
      DIRECT_RESOLUTION
    );
    count++;
  }

  isRandomizing = false;
  var mLabel = mainOnly ? " [Main]" : "";
  host.showPopupNotification(
    "Nudge " + nudge.toFixed(1) + "%" + mLabel + " | " + count + "/" +
    directParamIds.length + " | " + deviceName
  );
  println(
    "[Randomizer] Direct nudge: " + count + " touched (" +
    ups + " up / " + downs + " down)" + mLabel
  );
}

// --- Randomize entry point ---

function beginRandomize(fullRandom) {
  if (isRandomizing) return;
  isRandomizing = true;

  var amount = amountSetting.get() * 100;

  if (pageCount > 0) {
    beginRcRandomize(amount, fullRandom);
  } else {
    beginDirectRandomize(amount, fullRandom);
  }
}

// --- Remote Controls path (plugins with RC pages) ---

function beginRcRandomize(amount, fullRandom) {
  var targetPages = denormPages();
  targetPages = Math.min(targetPages, pageCount);
  if (targetPages < 1) targetPages = 1;

  var mTag = isMainOnly() ? " [MAIN ONLY]" : "";
  println(
    "[Randomizer] RC mode: " + deviceName +
    " | " + Math.round(amount) + "% | " +
    targetPages + "/" + pageCount + " pages | fullRandom=" + fullRandom + mTag
  );

  remoteControls.selectedPageIndex().set(0);
  host.scheduleTask(function () {
    walkRcPages(0, targetPages, amount, fullRandom);
  }, 200);
}

function walkRcPages(current, total, amount, fullRandom) {
  var hit = randomizeRcPage(amount, fullRandom);
  println("[Randomizer]   Page " + current + ": " + hit + "/8 params");

  var next = current + 1;
  if (next < total) {
    remoteControls.selectNext();
    host.scheduleTask(function () {
      walkRcPages(next, total, amount, fullRandom);
    }, 200);
  } else {
    host.scheduleTask(function () {
      finishRcRandomize(total, amount, fullRandom);
    }, 50);
  }
}

function randomizeRcPage(amount, fullRandom) {
  var count = 0;
  var mainOnly = isMainOnly();
  for (var i = 0; i < 8; i++) {
    if (!rcParamExists[i]) continue;
    if (mainOnly && !isMainControl(rcParamNames[i], "")) continue;
    count++;
    var val = computeNewValue(rcParamValues[i], amount, fullRandom);
    val = clampForParam(val, rcParamNames[i], "");
    remoteControls.getParameter(i).set(val);
  }
  return count;
}

function finishRcRandomize(total, amount, fullRandom) {
  if (startPage >= 0) {
    remoteControls.selectedPageIndex().set(startPage);
  } else {
    remoteControls.selectedPageIndex().set(0);
  }
  isRandomizing = false;

  var label = fullRandom ? "Full Random" : Math.round(amount) + "%";
  var mLabel = isMainOnly() ? " [Main]" : "";
  host.showPopupNotification(label + mLabel + " | " + total + " pg | " + deviceName);
  println("[Randomizer] RC done: " + label + mLabel + " across " + total + " page(s)");
}

// --- Direct Parameters path (fallback for plugins without RC pages) ---

function beginDirectRandomize(amount, fullRandom) {
  if (directParamIds.length === 0) {
    isRandomizing = false;
    println("[Randomizer] No RC pages and no direct params for: " + deviceName);
    host.showPopupNotification("No parameters found for " + deviceName);
    return;
  }

  var mainOnly = isMainOnly();
  var mTag = mainOnly ? " [MAIN ONLY]" : "";
  println(
    "[Randomizer] Direct mode: " + deviceName +
    " | " + Math.round(amount) + "% | " +
    directParamIds.length + " params | fullRandom=" + fullRandom + mTag
  );

  var count = 0;
  for (var i = 0; i < directParamIds.length; i++) {
    var id = directParamIds[i];
    if (mainOnly && !isMainControl(directParamNames[id] || "", id)) continue;
    var current = directParamValues[id] !== undefined ? directParamValues[id] : 0.5;
    var val = computeNewValue(current, amount, fullRandom);
    val = clampForParam(val, directParamNames[id] || "", id);
    cursorDevice.setDirectParameterValueNormalized(
      id,
      val * (DIRECT_RESOLUTION - 1),
      DIRECT_RESOLUTION
    );
    count++;
  }

  isRandomizing = false;

  var label = fullRandom ? "Full Random" : Math.round(amount) + "%";
  var mLabel = mainOnly ? " [Main]" : "";
  host.showPopupNotification(label + mLabel + " | " + count + " params (direct) | " + deviceName);
  println("[Randomizer] Direct done: " + label + mLabel + " on " + count + "/" + directParamIds.length + " params");
}

// --- Shared ---

function computeNewValue(currentVal, amount, fullRandom) {
  if (fullRandom) {
    return Math.random();
  }
  var deviation = (Math.random() * 2 - 1) * (amount / 100);
  return Math.min(1.0, Math.max(0.0, currentVal + deviation));
}

function flush() {}
function exit() {}
