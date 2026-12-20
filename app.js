"use strict";

// Dimensions ISSF des cibles (rayons en mm). La valeur décimale suit la règle ISSF :
// 10 + (rayon du 10 + rayon du plomb − distance centre/centre) / largeur d’anneau, plafonnée à 10,9.
const DISCIPLINES = {
  "pistolet-10m": {
    label: "Pistolet 10 m",
    enabled: true,
    shotsPerCartonOptions: [2, 5, 10],
    defaultShotsPerCarton: 10,
    tenRingRadiusMm: 5.75,
    ringWidthMm: 8,
    outerRingRadiusMm: 77.75,
    blackOuterRing: 7,
    pelletRadiusMm: 2.25,
    uncertaintyBandMm: 0.75
  },
  // Dimensions déclarées, détection non encore validée sur de vrais cartons.
  "carabine-10m": {
    label: "Carabine 10 m",
    enabled: true,
    shotsPerCartonOptions: [1, 2, 5],
    defaultShotsPerCarton: 1,
    tenRingRadiusMm: 0.25,
    ringWidthMm: 2.5,
    outerRingRadiusMm: 22.75,
    blackOuterRing: 4,
    pelletRadiusMm: 2.25,
    uncertaintyBandMm: 0.2
  }
};
const DEFAULT_DISCIPLINE = "pistolet-10m";

function disciplineOf(target) {
  return DISCIPLINES[target && target.discipline] || DISCIPLINES[DEFAULT_DISCIPLINE];
}

// Rayon extérieur de l’anneau « ring » (10 = le dix, 1 = le plus grand).
function ringRadiusMm(discipline, ring) {
  return discipline.tenRingRadiusMm + (10 - ring) * discipline.ringWidthMm;
}

function blackAreaRadiusMm(discipline) {
  return ringRadiusMm(discipline, discipline.blackOuterRing);
}

function pelletRadiusPx(target) {
  const discipline = disciplineOf(target);
  return target.outerRadiusPx * discipline.pelletRadiusMm / discipline.outerRingRadiusMm;
}
const SHOTS_PER_CARTON_KEY = "carton.shots-per-carton.v1";
const MAX_SPLIT_SHOTS_PER_COMPONENT = 10;
const HOLE_AREA_ESTIMATE_FACTOR = 0.85;
// Gain minimal (en fraction de l’aire d’un trou) pour compter un plomb de plus dans une zone.
const DISC_SPLIT_MIN_GAIN = 0.3;
// Au-dessous de cette fraction de l’aire d’un trou, une zone sombre plus claire que
// l’encre est une annotation (crayon), pas un trou.
const PENCIL_MAX_AREA_FRACTION = 0.5;
const MAX_SINGLE_HOLE_ASPECT_RATIO = 2.1;
const MATCH_SHOT_LIMIT = 60;
const BULL_MORPHOLOGY_RADIUS = 1;
const BULL_EDGE_MARGIN = 0.04;
const DARK_HOLE_LUMINANCE_RATIO = 0.5;
const DARK_HOLE_MIN_BULL_LUMINANCE = 1;
const TOUCH_POINTER_OFFSET_PX = 60;
const MIN_IMAGE_ZOOM = 1;
const MAX_IMAGE_ZOOM = 4;
const IMAGE_ZOOM_STEP = 0.5;
const SAVED_SERIES_KEY = "carton.saved-series.v1";
const NEGATIVE_VIEW_KEY = "carton.negative-view.v1";

function loadNegativeView() {
  try {
    return window.localStorage.getItem(NEGATIVE_VIEW_KEY) === "1";
  } catch {
    return false;
  }
}

const state = {
  targets: [],
  activeId: null,
  mode: "center",
  cursorPoint: null,
  touchPlacement: null,
  cropMode: false,
  cropSelection: null,
  cropDragStart: null,
  cropPreviousSelection: null,
  cropAutoDetected: false,
  analysisBusy: false,
  nextId: 1,
  toastTimer: null,
  cameraStream: null,
  savedSeries: [],
  savedMatches: [],
  savedSeriesLoadError: null,
  watch: null,
  watchWarning: null,
  watchResumeHandle: null,
  selectedDiscipline: DEFAULT_DISCIPLINE,
  negativeView: loadNegativeView(),
  defaultShotsPerCarton: {
    "pistolet-10m": loadDefaultShotsPerCarton("pistolet-10m"),
    "carabine-10m": loadDefaultShotsPerCarton("carabine-10m")
  }
};

function shotsPerCartonOptions(disciplineId = DEFAULT_DISCIPLINE) {
  return (DISCIPLINES[disciplineId] || DISCIPLINES[DEFAULT_DISCIPLINE]).shotsPerCartonOptions;
}

function normalizeShotsPerCarton(value, disciplineId = DEFAULT_DISCIPLINE) {
  const number = Number(value);
  return shotsPerCartonOptions(disciplineId).includes(number) ? number : null;
}

function defaultShotsPerCartonKey(disciplineId) {
  return disciplineId === DEFAULT_DISCIPLINE
    ? SHOTS_PER_CARTON_KEY
    : `${SHOTS_PER_CARTON_KEY}.${disciplineId}`;
}

function loadDefaultShotsPerCarton(disciplineId) {
  try {
    return normalizeShotsPerCarton(
      window.localStorage.getItem(defaultShotsPerCartonKey(disciplineId)),
      disciplineId
    ) || DISCIPLINES[disciplineId].defaultShotsPerCarton;
  } catch (error) {
    return DISCIPLINES[disciplineId].defaultShotsPerCarton;
  }
}

function setDefaultShotsPerCarton(value, disciplineId) {
  const normalized = normalizeShotsPerCarton(value, disciplineId);
  if (!normalized) return;
  state.defaultShotsPerCarton[disciplineId] = normalized;
  try {
    window.localStorage.setItem(defaultShotsPerCartonKey(disciplineId), String(normalized));
  } catch (error) {
    // Préférence de confort : sans stockage, la valeur reste valable pour la session.
  }
}

function defaultShotsPerCartonFor(disciplineId) {
  return normalizeShotsPerCarton(state.defaultShotsPerCarton[disciplineId], disciplineId)
    || DISCIPLINES[disciplineId].defaultShotsPerCarton;
}

function expectedShotsFor(target) {
  const disciplineId = target && target.discipline || DEFAULT_DISCIPLINE;
  return normalizeShotsPerCarton(target && target.expectedShots, disciplineId)
    || defaultShotsPerCartonFor(disciplineId);
}

// Demande confirmation si le nombre de tirs pointés ne correspond pas au carton.
function confirmShotCount(target) {
  const expected = expectedShotsFor(target);
  const count = scoresFor(target).length;
  if (count === expected) return true;
  return window.confirm(`Ce carton compte ${count} tir(s) pointé(s) pour ${expected} plombs attendus. Continuer quand même ?`);
}

const elements = {
  disciplineToggle: document.getElementById("discipline-toggle"),
  disciplineHelp: document.getElementById("discipline-help"),
  disciplineTag: document.getElementById("discipline-tag"),
  disciplineWarning: document.getElementById("discipline-warning"),
  imagePicker: document.getElementById("image-picker"),
  cameraPicker: document.getElementById("camera-picker"),
  numberRangeDialog: document.getElementById("number-range-dialog"),
  numberRangeForm: document.getElementById("number-range-form"),
  numberRangeCopy: document.getElementById("number-range-copy"),
  numberRangeFirst: document.getElementById("number-range-first"),
  numberRangeLast: document.getElementById("number-range-last"),
  numberRangeError: document.getElementById("number-range-error"),
  skipNumberRange: document.getElementById("skip-number-range"),
  addImages: document.getElementById("add-images"),
  takePhoto: document.getElementById("take-photo"),
  watchFolder: document.getElementById("watch-folder"),
  watchStatus: document.getElementById("watch-status"),
  cameraDialog: document.getElementById("camera-dialog"),
  cameraVideo: document.getElementById("camera-video"),
  cameraPlaceholder: document.getElementById("camera-placeholder"),
  cameraStatus: document.getElementById("camera-status"),
  capturePhoto: document.getElementById("capture-photo"),
  cameraFallback: document.getElementById("camera-fallback"),
  targetSelect: document.getElementById("target-select"),
  stageShell: document.getElementById("stage-shell"),
  stage: document.getElementById("image-stage"),
  emptyState: document.getElementById("empty-state"),
  image: document.getElementById("target-image"),
  overlay: document.getElementById("target-overlay"),
  zoomControls: document.getElementById("image-zoom-controls"),
  negativeToggle: document.getElementById("negative-toggle"),
  zoomOut: document.getElementById("zoom-out"),
  zoomIn: document.getElementById("zoom-in"),
  zoomReset: document.getElementById("zoom-reset"),
  imageName: document.getElementById("image-name"),
  imageDimensions: document.getElementById("image-dimensions"),
  groupCenterHelp: document.getElementById("group-center-help"),
  stepNumber: document.getElementById("step-number"),
  stepTitle: document.getElementById("step-title"),
  stepCopy: document.getElementById("step-copy"),
  analysisNote: document.getElementById("analysis-note"),
  centerButton: document.getElementById("center-button"),
  radiusButton: document.getElementById("radius-button"),
  shotsButton: document.getElementById("shots-button"),
  analyzeButton: document.getElementById("analyze-button"),
  cropButton: document.getElementById("crop-button"),
  cropControls: document.getElementById("crop-controls"),
  cropHelp: document.getElementById("crop-help"),
  cropCancel: document.getElementById("crop-cancel"),
  cropApply: document.getElementById("crop-apply"),
  undoButton: document.getElementById("undo-button"),
  clearButton: document.getElementById("clear-button"),
  seriesCount: document.getElementById("series-count"),
  integerTotal: document.getElementById("integer-total"),
  decimalTotal: document.getElementById("decimal-total"),
  cartonNumber: document.getElementById("carton-number"),
  cartonDiscipline: document.getElementById("carton-discipline"),
  shotsPerCarton: document.getElementById("shots-per-carton"),
  matchShotsPerCarton: document.getElementById("match-shots-per-carton"),
  saveSeries: document.getElementById("save-series"),
  startMatch: document.getElementById("start-match"),
  matchSummary: document.getElementById("match-summary"),
  addSeriesToMatch: document.getElementById("add-series-to-match"),
  savedMatchCount: document.getElementById("saved-match-count"),
  savedMatchList: document.getElementById("saved-match-list"),
  exportSavedSeries: document.getElementById("export-saved-series"),
  exportSavedSeriesCsv: document.getElementById("export-saved-series-csv"),
  savedCount: document.getElementById("saved-count"),
  savedList: document.getElementById("saved-list"),
  shotListHint: document.getElementById("shot-list-hint"),
  shotCountBadge: document.getElementById("shot-count-badge"),
  shotList: document.getElementById("shot-list"),
  toast: document.getElementById("toast")
};

function populateShotsPerCartonSelect(select, disciplineId, selectedValue, match = false) {
  const options = shotsPerCartonOptions(disciplineId);
  select.replaceChildren();
  options.forEach((value) => {
    const option = document.createElement("option");
    option.value = String(value);
    option.textContent = match
      ? `${value} plomb${value === 1 ? "" : "s"} (${Math.ceil(MATCH_SHOT_LIMIT / value)} cartons)`
      : String(value);
    select.appendChild(option);
  });
  select.value = String(
    normalizeShotsPerCarton(selectedValue, disciplineId)
      || defaultShotsPerCartonFor(disciplineId)
  );
}

function renderDisciplineChoice() {
  const discipline = DISCIPLINES[state.selectedDiscipline];
  elements.disciplineToggle.querySelectorAll("[data-discipline]").forEach((button) => {
    const isSelected = button.dataset.discipline === state.selectedDiscipline;
    button.classList.toggle("is-selected", isSelected);
    button.setAttribute("aria-pressed", String(isSelected));
  });
  document.documentElement.classList.toggle(
    "discipline-carabine",
    state.selectedDiscipline === "carabine-10m"
  );
  elements.disciplineHelp.textContent = state.selectedDiscipline === "carabine-10m"
    ? "Expérimental · scores non validés"
    : "Appliqué aux prochains cartons importés";
  elements.disciplineTag.textContent = state.selectedDiscipline === "carabine-10m"
    ? "NON VALIDÉ"
    : "BÊTA";
  elements.disciplineTag.classList.toggle("discipline-tag-warning", state.selectedDiscipline === "carabine-10m");
  elements.disciplineTag.title = `${discipline.label} · ${elements.disciplineHelp.textContent}`;
}

function activeTarget() {
  return state.targets.find((target) => target.id === state.activeId) || null;
}

function targetDisplayName(target) {
  return target.cartonNumber ? `N° ${target.cartonNumber} · ${target.name}` : target.name;
}

function formatDecimal(value) {
  return value.toLocaleString("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

// Étirement vertical mesuré sur le scan (rayon vertical / rayon horizontal) ; 1 si inconnu.
function radiusScaleYOf(target) {
  const value = target && target.radiusScaleY;
  return Number.isFinite(value) && value > 0 ? value : 1;
}

// Distance au centre, ramenée à l’échelle horizontale (celle de outerRadiusPx).
function targetDistancePx(target, point) {
  const toMm = target.projection && target.projection.toMm;
  if (toMm) {
    // Calage projectif (photo de biais) : distance réelle sur le carton, en mm,
    // reconvertie à l’échelle de outerRadiusPx.
    const mm = applyHomography(toMm, point.x, point.y);
    return Math.hypot(mm.x, mm.y) * (target.outerRadiusPx / disciplineOf(target).outerRingRadiusMm);
  }
  return Math.hypot(point.x - target.center.x, (point.y - target.center.y) / radiusScaleYOf(target));
}

// Écart (mm) sous lequel un changement de dixième est signalé comme incertain.
const DECIMAL_LIMIT_MM = 0.05;

// Point entier d’un score décimal saisi : 0 hors cible, sinon la partie entière (10,4 → 10).
function manualIntegerOf(decimal) {
  return decimal < 1 ? 0 : Math.floor(decimal + 1e-9);
}

// Lit un score saisi (« 9,4 », « 9.4 », « 10 ») ; null si vide, undefined si invalide.
function parseManualScore(text) {
  const cleaned = String(text || "").trim().replace(",", ".");
  if (!cleaned) return null;
  if (!/^\d{1,2}(\.\d)?$/.test(cleaned)) return undefined;
  const value = Number(cleaned);
  if (value === 0 || (value >= 1 && value <= 10.9)) return Math.round(value * 10) / 10;
  return undefined;
}

function scoreShot(target, point) {
  if (!target.center || !target.outerRadiusPx) return null;

  const discipline = disciplineOf(target);
  const tenRadius = discipline.tenRingRadiusMm;
  const ringWidth = discipline.ringWidthMm;
  const distancePx = targetDistancePx(target, point);
  const centerDistanceMm = (distancePx / target.outerRadiusPx) * discipline.outerRingRadiusMm;
  const distanceMm = Math.max(0, centerDistanceMm - discipline.pelletRadiusMm);
  // Point entier : un plomb qui touche la ligne imprimée prend la valeur supérieure. On
  // compare donc au bord extérieur des lignes, mesuré sur le carton (calage par anneaux).
  const lineEdge = target.projection && Number.isFinite(target.projection.lineEdgeMm)
    ? target.projection.lineEdgeMm
    : 0;
  const lineDistanceMm = Math.max(0, distanceMm - lineEdge);
  const uncertaintyReasons = [];
  if (point.uncertaintyReason) uncertaintyReasons.push(point.uncertaintyReason);

  let nearestRingDistanceMm = Infinity;
  for (let ring = 1; ring <= 10; ring += 1) {
    nearestRingDistanceMm = Math.min(nearestRingDistanceMm, Math.abs(lineDistanceMm - ringRadiusMm(discipline, ring)));
  }
  if (nearestRingDistanceMm <= discipline.uncertaintyBandMm) {
    const threshold = discipline.uncertaintyBandMm.toLocaleString("fr-FR", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
    uncertaintyReasons.push(`Impact à moins de ${threshold} mm d’une ligne de score.`);
  }
  const withUncertainty = (integer, decimal) => ({ integer, decimal, uncertaintyReasons });

  if (lineDistanceMm > discipline.outerRingRadiusMm + 1e-9) {
    if (Number.isFinite(point.manualDecimal)) {
      return { integer: manualIntegerOf(point.manualDecimal), decimal: point.manualDecimal, uncertaintyReasons: [], manual: true, computedDecimal: 0 };
    }
    return withUncertainty(0, 0);
  }

  const integer = lineDistanceMm <= tenRadius
    ? 10
    : Math.max(1, 10 - Math.ceil((lineDistanceMm - tenRadius) / ringWidth - 1e-9));
  // Règle ISSF, tronquée au dixième et plafonnée à 10,9
  // (pistolet 10 m : 11 − distance centre/centre / 8 mm).
  const issfDecimal = Math.floor(
    (10 + (tenRadius + discipline.pelletRadiusMm - centerDistanceMm) / ringWidth) * 10 + 1e-9
  ) / 10;
  const decimal = Math.round(Math.min(integer + 0.9, Math.max(integer, issfDecimal)) * 10) / 10;
  // Dixième à la limite : la mesure tombe tout près d’un changement de dixième. D’un
  // scan à l’autre, le centre d’un même trou varie de quelques centièmes de millimètre,
  // assez pour faire basculer le dixième ; la machine de notation peut trancher autrement.
  const tenths = (10 + (tenRadius + discipline.pelletRadiusMm - centerDistanceMm) / ringWidth) * 10;
  const tenthMm = ringWidth / 10;
  const belowMm = (tenths - Math.floor(tenths + 1e-9)) * tenthMm;
  const aboveMm = tenthMm - belowMm;
  const lower = Math.round(Math.floor(tenths + 1e-9)) / 10;
  if (decimal === Math.round(lower * 10) / 10) {
    const pair = belowMm <= DECIMAL_LIMIT_MM && lower >= 1.1 - 1e-9
      ? [lower - 0.1, lower]
      : aboveMm <= DECIMAL_LIMIT_MM && lower <= 10.8 + 1e-9
        ? [lower, lower + 0.1]
        : null;
    if (pair) {
      uncertaintyReasons.push(`Dixième à la limite entre ${formatDecimal(Math.round(pair[0] * 10) / 10)} et ${formatDecimal(Math.round(pair[1] * 10) / 10)} (à moins de ${DECIMAL_LIMIT_MM.toLocaleString("fr-FR")} mm près) : vérifiez, ou saisissez le score de la machine.`);
    }
  }
  if (Number.isFinite(point.manualDecimal)) {
    // Score saisi à la main : il remplace le calcul, qui reste affiché pour comparaison.
    return {
      integer: manualIntegerOf(point.manualDecimal),
      decimal: point.manualDecimal,
      uncertaintyReasons: [],
      manual: true,
      computedDecimal: decimal
    };
  }
  return withUncertainty(integer, decimal);
}

async function loadTargetImage(target) {
  const image = new Image();
  image.src = target.url;
  await image.decode();
  return image;
}

function detectTargetGeometry(target, image) {
  const width = Math.min(480, target.width);
  const height = Math.max(1, Math.round(target.height * width / target.width));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) {
    throw new Error("L’image n’est pas prête pour l’analyse.");
  }

  context.drawImage(image, 0, 0, width, height);
  const pixels = context.getImageData(0, 0, width, height).data;
  const pixelCount = width * height;
  const queue = new Int32Array(pixelCount);
  const rawDark = new Uint8Array(pixelCount);
  for (let index = 0; index < pixelCount; index += 1) {
    const offset = index * 4;
    rawDark[index] = (pixels[offset] + pixels[offset + 1] + pixels[offset + 2]) / 3 <= 100 ? 1 : 0;
  }
  const neighbourhood3x3 = (source, wantAny) => {
    const result = new Uint8Array(pixelCount);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        let value = wantAny ? 0 : 1;
        for (let dy = -1; dy <= 1 && value === (wantAny ? 0 : 1); dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            const nx = x + dx;
            const ny = y + dy;
            const inside = nx >= 0 && ny >= 0 && nx < width && ny < height ? source[ny * width + nx] : 0;
            if (wantAny && inside) { value = 1; break; }
            if (!wantAny && !inside) { value = 0; break; }
          }
        }
        result[y * width + x] = value;
      }
    }
    return result;
  };
  // 0,4 % de l’image : le noir d’une cible carabine (Ø 30,5 mm) sur une page A4 entière
  // n’en occupe que 1,2 %.
  const minimumArea = pixelCount * 0.004;
  const scaleX = target.width / width;
  const scaleY = target.height / height;

  // Zones sombres, compactes et rondes d’un masque : candidates au disque noir.
  const roundDarkRegions = (mask) => {
    const visited = new Uint8Array(pixelCount);
    const regions = [];
    for (let start = 0; start < pixelCount; start += 1) {
      if (visited[start]) continue;
      visited[start] = 1;
      if (!mask[start]) continue;
      let head = 0;
      let tail = 0;
      let minX = width;
      let minY = height;
      let maxX = 0;
      let maxY = 0;
      let touchesEdge = false;
      queue[tail++] = start;
      while (head < tail) {
        const current = queue[head++];
        const x = current % width;
        const y = Math.floor(current / width);
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
        if (x === 0 || y === 0 || x === width - 1 || y === height - 1) touchesEdge = true;
        const neighbours = [
          x > 0 ? current - 1 : -1,
          x + 1 < width ? current + 1 : -1,
          y > 0 ? current - width : -1,
          y + 1 < height ? current + width : -1
        ];
        neighbours.forEach((neighbour) => {
          if (neighbour < 0 || visited[neighbour]) return;
          visited[neighbour] = 1;
          if (mask[neighbour]) queue[tail++] = neighbour;
        });
      }
      const boxWidth = maxX - minX + 1;
      const boxHeight = maxY - minY + 1;
      if (touchesEdge || tail < minimumArea) continue;
      // Le disque noir n’occupe jamais presque toute l’image (image en négatif, fond sombre…).
      if (boxWidth > width * 0.9 || boxHeight > height * 0.9) continue;
      if (boxWidth / boxHeight < 0.7 || boxWidth / boxHeight > 1.3 || tail / (boxWidth * boxHeight) < 0.45) continue;
      regions.push({
        area: tail,
        center: { x: ((minX + maxX + 1) / 2) * scaleX, y: ((minY + maxY + 1) / 2) * scaleY },
        blackRadiusPx: (boxWidth * scaleX + boxHeight * scaleY) / 4
      });
    }
    return regions;
  };

  // Deux masques : brut, et « fermé » (lignes claires fines comblées). Le masque fermé
  // garde entier un disque noir découpé par des anneaux imprimés en clair, mais peut
  // souder au disque les chiffres sombres voisins. On garde la plus grande zone dont
  // le bord se laisse ajuster comme un vrai disque à pleine résolution.
  const rawRegions = roundDarkRegions(rawDark);
  const candidates = [...rawRegions, ...roundDarkRegions(neighbourhood3x3(neighbourhood3x3(rawDark, true), false))]
    .sort((a, b) => b.area - a.area);
  if (!candidates.length) return null;
  let coarse = null;
  let refined = null;
  for (const candidate of candidates) {
    const fit = refineBlackDisk(image, target.width, target.height, candidate);
    if (fit) {
      coarse = candidate;
      refined = fit;
      break;
    }
  }
  if (!refined) {
    // Aucun bord net : estimation grossière sur la plus grande zone du masque brut.
    coarse = rawRegions.sort((a, b) => b.area - a.area)[0] || candidates[0];
    refined = coarse;
  }
  const blackRadiusPx = refined.blackRadiusPx;
  const discipline = disciplineOf(target);
  // Référence finale : les anneaux imprimés, quand ils sont assez visibles.
  const rings = refined === coarse
    ? null
    : fitTargetProjection(image, target.width, target.height, discipline, refined);
  const centerX = rings ? rings.center.x : refined.center.x;
  const centerY = rings ? rings.center.y : refined.center.y;
  const radiusScaleY = rings ? rings.radiusScaleY : refined.radiusScaleY || 1;
  const outerRadiusPx = rings
    ? rings.pxPerMm * discipline.outerRingRadiusMm
    : blackRadiusPx * (discipline.outerRingRadiusMm / blackAreaRadiusMm(discipline));
  const halfSide = outerRadiusPx * 1.08;
  const left = Math.max(0, centerX - halfSide);
  const top = Math.max(0, centerY - halfSide * radiusScaleY);
  const right = Math.min(target.width, centerX + halfSide);
  const bottom = Math.min(target.height, centerY + halfSide * radiusScaleY);

  return {
    center: { x: centerX, y: centerY },
    blackRadiusPx,
    outerRadiusPx,
    radiusScaleY,
    ringCount: rings ? rings.ringCount : 0,
    projection: rings ? { toMm: rings.toMm, rmsMm: rings.rmsMm, lineEdgeMm: rings.lineEdgeMm, lineWidthMm: rings.lineWidthMm } : null,
    crop: { x: left, y: top, width: right - left, height: bottom - top }
  };
}

const DISK_REFINE_MAX_SIDE_PX = 1600;
const DISK_REFINE_RAYS = 360;
const MAX_SCAN_STRETCH = 0.06;
const DISK_HOLE_MIN_INK_LEVEL = 20;

// Ajuste un cercle (centre et rayon) sur le bord du disque noir, mesuré au
// sous-pixel le long de rayons partant de l’extérieur. Les rayons perturbés par
// un trou à cheval sur le bord sont écartés par un second ajustement robuste.
function refineBlackDisk(image, imageWidth, imageHeight, coarse) {
  const half = coarse.blackRadiusPx * 1.3;
  const sourceX = Math.max(0, Math.floor(coarse.center.x - half));
  const sourceY = Math.max(0, Math.floor(coarse.center.y - half));
  const sourceWidth = Math.min(imageWidth, Math.ceil(coarse.center.x + half)) - sourceX;
  const sourceHeight = Math.min(imageHeight, Math.ceil(coarse.center.y + half)) - sourceY;
  if (sourceWidth < 20 || sourceHeight < 20) return null;
  const scale = Math.min(1, DISK_REFINE_MAX_SIDE_PX / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(image, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, width, height);
  const pixels = context.getImageData(0, 0, width, height).data;
  const luminanceAt = (x, y) => {
    const offset = (y * width + x) * 4;
    return 0.299 * pixels[offset] + 0.587 * pixels[offset + 1] + 0.114 * pixels[offset + 2];
  };
  const sample = (x, y) => {
    if (x < 0 || y < 0 || x >= width - 1 || y >= height - 1) return null;
    const left = Math.floor(x);
    const top = Math.floor(y);
    const fx = x - left;
    const fy = y - top;
    return (luminanceAt(left, top) * (1 - fx) + luminanceAt(left + 1, top) * fx) * (1 - fy)
      + (luminanceAt(left, top + 1) * (1 - fx) + luminanceAt(left + 1, top + 1) * fx) * fy;
  };

  const centerX = (coarse.center.x - sourceX) * scale;
  const centerY = (coarse.center.y - sourceY) * scale;
  const radius = coarse.blackRadiusPx * scale;
  const median = (values) => {
    const sorted = values.filter((value) => value !== null).sort((a, b) => a - b);
    return sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
  };
  const ringValues = (from, to) => {
    const values = [];
    for (let ray = 0; ray < DISK_REFINE_RAYS; ray += 2) {
      const angle = (ray / DISK_REFINE_RAYS) * Math.PI * 2;
      for (let factor = from; factor <= to; factor += 0.01) {
        values.push(sample(centerX + Math.cos(angle) * radius * factor, centerY + Math.sin(angle) * radius * factor));
      }
    }
    return values;
  };
  const blackLevel = median(ringValues(0.88, 0.95));
  const paperLevel = median(ringValues(1.05, 1.1));
  if (blackLevel === null || paperLevel === null || paperLevel - blackLevel < 40) return null;
  const threshold = (blackLevel + paperLevel) / 2;
  const sustain = Math.max(2, Math.round(radius * 0.02));
  // Encre grise et fond de scanner noir : un trou est nettement plus noir que l’encre.
  // Un rayon qui traverse un trou près du bord ne mesure pas le bord du disque : il est
  // écarté. Avec un noir écrasé (encre presque à 0), la distinction est impossible.
  const holeThreshold = blackLevel >= DISK_HOLE_MIN_INK_LEVEL ? blackLevel * DARK_HOLE_LUMINANCE_RATIO : -1;

  const edgePoints = [];
  for (let ray = 0; ray < DISK_REFINE_RAYS; ray += 1) {
    const angle = (ray / DISK_REFINE_RAYS) * Math.PI * 2;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const at = (r) => sample(centerX + cos * r, centerY + sin * r);
    if (holeThreshold > 0) {
      let crossesHole = false;
      for (let r = radius * 1.12; r >= radius * 0.85 && !crossesHole; r -= 1) {
        const value = at(r);
        if (value !== null && value < holeThreshold) crossesHole = true;
      }
      if (crossesHole) continue;
    }
    let previous = at(radius * 1.12);
    for (let r = radius * 1.12 - 0.5; r >= radius * 0.85; r -= 0.5) {
      const current = at(r);
      if (current === null || previous === null) break;
      if (current < threshold && previous >= threshold) {
        let sustained = true;
        for (let step = 1; step <= sustain; step += 1) {
          const inner = at(r - step);
          if (inner === null || inner >= threshold) {
            sustained = false;
            break;
          }
        }
        if (sustained) {
          const edgeRadius = r + 0.5 * (threshold - current) / (previous - current);
          edgePoints.push({ x: centerX + cos * edgeRadius, y: centerY + sin * edgeRadius });
          break;
        }
      }
      previous = current;
    }
  }
  if (edgePoints.length < DISK_REFINE_RAYS * 0.4) return null;

  // Ajustement par moindres carrés d’une ellipse alignée sur les axes de l’image :
  // un scanner à défilement peut étirer l’image d’un ou deux pour cent dans le
  // sens d’avance du papier. Équation : x² + B·y² + C·x + D·y + E = 0.
  const fitEllipse = (points) => {
    const m = Array.from({ length: 4 }, () => [0, 0, 0, 0, 0]);
    points.forEach((point) => {
      const x = point.x - centerX;
      const y = point.y - centerY;
      const row = [y * y, x, y, 1];
      const rhs = -x * x;
      for (let i = 0; i < 4; i += 1) {
        for (let j = 0; j < 4; j += 1) m[i][j] += row[i] * row[j];
        m[i][4] += row[i] * rhs;
      }
    });
    for (let col = 0; col < 4; col += 1) {
      let pivot = col;
      for (let row = col + 1; row < 4; row += 1) if (Math.abs(m[row][col]) > Math.abs(m[pivot][col])) pivot = row;
      [m[col], m[pivot]] = [m[pivot], m[col]];
      if (Math.abs(m[col][col]) < 1e-12) return null;
      for (let row = 0; row < 4; row += 1) {
        if (row === col) continue;
        const factor = m[row][col] / m[col][col];
        for (let k = col; k < 5; k += 1) m[row][k] -= factor * m[col][k];
      }
    }
    const [b, c, d, e] = m.map((row, index) => row[4] / row[index]);
    if (!(b > 0)) return null;
    const x = -c / 2;
    const y = -d / (2 * b);
    const rx2 = x * x + b * y * y - e;
    if (!(rx2 > 0)) return null;
    const rx = Math.sqrt(rx2);
    return { x: centerX + x, y: centerY + y, rx, ry: rx / Math.sqrt(b) };
  };
  const residualOf = (ellipse, { x, y }) =>
    Math.abs(Math.hypot((x - ellipse.x) / ellipse.rx, (y - ellipse.y) / ellipse.ry) - 1) * ellipse.rx;

  // Ajustement robuste : on écarte à plusieurs reprises les points trop éloignés
  // (trou ou chiffre collé au bord), l’ellipse se recentrant à chaque passe.
  let ellipse = fitEllipse(edgePoints);
  if (!ellipse) return null;
  for (let pass = 0; pass < 3 && ellipse; pass += 1) {
    const residuals = edgePoints.map((point) => residualOf(ellipse, point));
    const spread = median(residuals.slice()) * 1.4826;
    const kept = edgePoints.filter((_, index) => residuals[index] <= Math.max(1, 3 * spread));
    if (kept.length < DISK_REFINE_RAYS * 0.3) return null;
    ellipse = fitEllipse(kept);
  }
  if (!ellipse || Math.abs(ellipse.rx / radius - 1) > 0.1) return null;
  const radiusScaleY = ellipse.ry / ellipse.rx;
  if (Math.abs(radiusScaleY - 1) > MAX_SCAN_STRETCH) return null;

  return {
    // Les positions échantillonnées ont leurs centres de pixels sur les entiers.
    center: { x: sourceX + (ellipse.x + 0.5) / scale, y: sourceY + (ellipse.y + 0.5) / scale },
    blackRadiusPx: ellipse.rx / scale,
    radiusScaleY
  };
}

const RING_FIT_MAX_SIDE_PX = 2400;
const RING_FIT_RAYS = 720;
const RING_FIT_AXIS_GAP_DEG = 8;
// Au-delà de 0,1 mm d’écart moyen, le carton est déformé (glissé dans le scanner) :
// le calage reste meilleur que sur le disque noir seul, mais la note le signale.
const RING_FIT_MAX_RMS_MM = 0.25;
const RING_FIT_GOOD_RMS_MM = 0.1;
// Épaisseur maximale retenue pour une ligne d’anneau (au-delà : flou de la photo).
const RING_LINE_MAX_WIDTH_MM = 0.3;

// Homographies 3 × 3 (tableaux de 9 nombres, ligne par ligne).
function applyHomography(h, x, y) {
  const w = h[6] * x + h[7] * y + h[8];
  return { x: (h[0] * x + h[1] * y + h[2]) / w, y: (h[3] * x + h[4] * y + h[5]) / w };
}

function multiplyHomography(a, b) {
  const result = new Array(9).fill(0);
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      for (let k = 0; k < 3; k += 1) result[row * 3 + col] += a[row * 3 + k] * b[k * 3 + col];
    }
  }
  return result;
}

function invertHomography(h) {
  const [a, b, c, d, e, f, g, i, j] = h;
  const det = a * (e * j - f * i) - b * (d * j - f * g) + c * (d * i - e * g);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-18) return null;
  return [
    (e * j - f * i) / det, (c * i - b * j) / det, (b * f - c * e) / det,
    (f * g - d * j) / det, (a * j - c * g) / det, (c * d - a * f) / det,
    (d * i - e * g) / det, (b * g - a * i) / det, (a * e - b * d) / det
  ];
}

function normalizeHomography(h) {
  return h.map((value) => value / h[8]);
}

// Résout un système linéaire carré par élimination de Gauss (pivot partiel).
function solveLinearSystem(matrix, vector) {
  const n = vector.length;
  const m = matrix.map((row, index) => [...row, vector[index]]);
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < n; row += 1) if (Math.abs(m[row][col]) > Math.abs(m[pivot][col])) pivot = row;
    [m[col], m[pivot]] = [m[pivot], m[col]];
    if (Math.abs(m[col][col]) < 1e-15) return null;
    for (let row = 0; row < n; row += 1) {
      if (row === col) continue;
      const factor = m[row][col] / m[col][col];
      for (let k = col; k <= n; k += 1) m[row][k] -= factor * m[col][k];
    }
  }
  return m.map((row, index) => row[n] / row[index]);
}

// Cale le carton par une homographie (image → millimètres du carton, centre en 0,0)
// ajustée sur les anneaux imprimés. Elle décrit exactement un carton plan vu sous un
// angle quelconque (photo prise de biais) et, comme cas particulier, l’étirement d’un
// scanner à défilement. Les anneaux sont cherchés le long de rayons tracés dans le
// repère du carton puis reportés sur l’image ; l’ajustement (Levenberg-Marquardt,
// pondération robuste) écarte les rayons qui croisent un trou ou un chiffre. Le
// règlement compte les points d’après ces anneaux.
function fitTargetProjection(image, imageWidth, imageHeight, discipline, disk) {
  const stretch = disk.radiusScaleY || 1;
  const blackRadiusMm = blackAreaRadiusMm(discipline);
  const pxPerMm = disk.blackRadiusPx / blackRadiusMm;
  const half = discipline.outerRingRadiusMm * pxPerMm * 1.12;
  const sourceX = Math.max(0, Math.floor(disk.center.x - half));
  const sourceY = Math.max(0, Math.floor(disk.center.y - half * stretch));
  const sourceWidth = Math.min(imageWidth, Math.ceil(disk.center.x + half)) - sourceX;
  const sourceHeight = Math.min(imageHeight, Math.ceil(disk.center.y + half * stretch)) - sourceY;
  if (sourceWidth < 40 || sourceHeight < 40) return null;
  const scale = Math.min(1, RING_FIT_MAX_SIDE_PX / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(image, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, width, height);
  const pixels = context.getImageData(0, 0, width, height).data;
  const luminance = new Float32Array(width * height);
  for (let index = 0; index < luminance.length; index += 1) {
    const offset = index * 4;
    luminance[index] = 0.299 * pixels[offset] + 0.587 * pixels[offset + 1] + 0.114 * pixels[offset + 2];
  }
  const sample = (x, y) => {
    if (!(x >= 0 && y >= 0 && x < width - 1 && y < height - 1)) return null;
    const left = Math.floor(x);
    const top = Math.floor(y);
    const fx = x - left;
    const fy = y - top;
    const i = top * width + left;
    return (luminance[i] * (1 - fx) + luminance[i + 1] * fx) * (1 - fy)
      + (luminance[i + width] * (1 - fx) + luminance[i + width + 1] * fx) * fy;
  };

  // Coordonnées de travail normalisées (centre approché en 0, rayon de l’anneau 1 ≈ 1)
  // pour un ajustement bien conditionné. Canevas : centres de pixels sur les entiers.
  const pxPerMmCanvas = pxPerMm * scale;
  const originX = (disk.center.x - sourceX) * scale - 0.5;
  const originY = (disk.center.y - sourceY) * scale - 0.5;
  const unit = discipline.outerRingRadiusMm * pxPerMmCanvas;
  const toWork = [1 / unit, 0, -originX / unit, 0, 1 / unit, -originY / unit, 0, 0, 1];
  const fromWork = invertHomography(toWork);
  // Modèle initial (disque noir) : travail → millimètres.
  let model = [
    discipline.outerRingRadiusMm, 0, 0,
    0, discipline.outerRingRadiusMm / stretch, 0,
    0, 0, 1
  ];

  const rings = [];
  for (let ring = 1; ring <= 10; ring += 1) {
    if (ring === discipline.blackOuterRing) continue;
    const radiusMm = ringRadiusMm(discipline, ring);
    if (radiusMm < discipline.ringWidthMm * 0.5) continue;
    rings.push({ radiusMm, insideBlack: radiusMm < blackRadiusMm });
  }

  const detect = (windowFraction) => {
    const inverse = invertHomography(model);
    if (!inverse) return [];
    const toCanvas = multiplyHomography(fromWork, inverse);
    const halfWindow = discipline.ringWidthMm * windowFraction;
    const contrastWindow = Math.max(halfWindow, discipline.ringWidthMm * 0.3);
    const stepMm = 0.25 / pxPerMmCanvas;
    const points = [];
    for (let ray = 0; ray < RING_FIT_RAYS; ray += 1) {
      const degrees = (ray / RING_FIT_RAYS) * 360;
      const fromAxis = degrees % 90;
      if (fromAxis < RING_FIT_AXIS_GAP_DEG || fromAxis > 90 - RING_FIT_AXIS_GAP_DEG) continue;
      const cos = Math.cos((degrees * Math.PI) / 180);
      const sin = Math.sin((degrees * Math.PI) / 180);
      rings.forEach((ringInfo, ringIndex) => {
        const sign = ringInfo.insideBlack ? 1 : -1;
        // Le contraste est jugé sur une fenêtre fixe assez large (une ligne floue déborde
        // de la fenêtre de recherche) ; le sommet n’est cherché que dans la fenêtre étroite.
        const values = [];
        const firstR = ringInfo.radiusMm - contrastWindow;
        for (let r = firstR; r <= ringInfo.radiusMm + contrastWindow; r += stepMm) {
          const point = applyHomography(toCanvas, r * cos, r * sin);
          const value = sample(point.x, point.y);
          if (value === null) return;
          values.push(sign * value);
        }
        const lowIndex = Math.max(1, Math.ceil((ringInfo.radiusMm - halfWindow - firstR) / stepMm));
        const highIndex = Math.min(values.length - 2, Math.floor((ringInfo.radiusMm + halfWindow - firstR) / stepMm));
        let best = lowIndex;
        for (let index = lowIndex; index <= highIndex; index += 1) if (values[index] > values[best]) best = index;
        if (best <= lowIndex || best >= highIndex) return;
        const sorted = values.slice().sort((a, b) => a - b);
        const baseline = sorted[Math.floor(sorted.length / 2)];
        if (values[best] - baseline < 15) return;
        // Épaisseur de la ligne imprimée : largeur à mi-hauteur du pic.
        const halfLevel = (values[best] + baseline) / 2;
        let lowEdge = best;
        while (lowEdge > 0 && values[lowEdge - 1] > halfLevel) lowEdge -= 1;
        let highEdge = best;
        while (highEdge < values.length - 1 && values[highEdge + 1] > halfLevel) highEdge += 1;
        const lowCross = lowEdge > 0
          ? lowEdge - (values[lowEdge] - halfLevel) / (values[lowEdge] - values[lowEdge - 1])
          : lowEdge;
        const highCross = highEdge < values.length - 1
          ? highEdge + (values[highEdge] - halfLevel) / (values[highEdge] - values[highEdge + 1])
          : highEdge;
        const lineWidthMm = (highCross - lowCross) * stepMm;
        const left = values[best - 1];
        const right = values[best + 1];
        const curvature = left - 2 * values[best] + right;
        const offset = curvature < 0 ? 0.5 * (left - right) / curvature : 0;
        const r = firstR + (best + offset) * stepMm;
        const canvasPoint = applyHomography(toCanvas, r * cos, r * sin);
        const workPoint = applyHomography(toWork, canvasPoint.x, canvasPoint.y);
        points.push({ x: workPoint.x, y: workPoint.y, radiusMm: ringInfo.radiusMm, ringIndex, lineWidthMm });
      });
    }
    return points;
  };

  // Paramètres : h0…h7 (h8 = 1) et un décalage commun des rayons (épaisseur des lignes).
  const residualsFor = (params, points) => {
    const h = [...params.slice(0, 8), 1];
    return points.map((point) => {
      const u = applyHomography(h, point.x, point.y);
      return Math.hypot(u.x, u.y) - (point.radiusMm + params[8]);
    });
  };
  const fit = (points, allowPerspective) => {
    let params = [...model.slice(0, 8), 0];
    let damping = 1e-3;
    let weights = points.map(() => 1);
    let residuals = residualsFor(params, points);
    const cost = (values) => values.reduce((sum, value, index) => sum + weights[index] * value * value, 0);
    for (let iteration = 0; iteration < 30; iteration += 1) {
      // Poids robustes (Huber) d’après la dispersion des résidus.
      const absolute = residuals.map(Math.abs).sort((a, b) => a - b);
      const sigma = Math.max(0.01, absolute[Math.floor(absolute.length / 2)] * 1.4826);
      weights = residuals.map((value) => {
        const ratio = Math.abs(value) / (2 * sigma);
        return ratio <= 1 ? 1 : (ratio > 3 ? 0 : 1 / ratio);
      });
      const free = allowPerspective ? [0, 1, 2, 3, 4, 5, 6, 7, 8] : [0, 1, 2, 3, 4, 5, 8];
      const jacobian = free.map((index) => {
        const step = 1e-6 * (1 + Math.abs(params[index]));
        const shifted = params.slice();
        shifted[index] += step;
        const moved = residualsFor(shifted, points);
        return moved.map((value, point) => (value - residuals[point]) / step);
      });
      const n = free.length;
      const normal = Array.from({ length: n }, () => new Array(n).fill(0));
      const gradient = new Array(n).fill(0);
      for (let point = 0; point < points.length; point += 1) {
        const weight = weights[point];
        if (!weight) continue;
        for (let i = 0; i < n; i += 1) {
          const ji = jacobian[i][point] * weight;
          gradient[i] -= ji * residuals[point];
          for (let j = i; j < n; j += 1) normal[i][j] += ji * jacobian[j][point];
        }
      }
      for (let i = 0; i < n; i += 1) for (let j = 0; j < i; j += 1) normal[i][j] = normal[j][i];
      const before = cost(residuals);
      let improved = false;
      for (let attempt = 0; attempt < 8 && !improved; attempt += 1) {
        const damped = normal.map((row, i) => row.map((value, j) => (i === j ? value * (1 + damping) + 1e-12 : value)));
        const delta = solveLinearSystem(damped, gradient);
        if (!delta) { damping *= 10; continue; }
        const candidate = params.slice();
        free.forEach((index, k) => { candidate[index] += delta[k]; });
        const candidateResiduals = residualsFor(candidate, points);
        if (cost(candidateResiduals) < before) {
          params = candidate;
          residuals = candidateResiduals;
          damping = Math.max(1e-7, damping / 3);
          improved = true;
          if (delta.every((value, k) => Math.abs(value) < 1e-9 * (1 + Math.abs(params[free[k]])))) iteration = 30;
        } else {
          damping *= 10;
        }
      }
      if (!improved) break;
    }
    model = [...params.slice(0, 8), 1];
    lineOffsetMm = params[8];
    return { residuals, weights };
  };

  let lineOffsetMm = 0;
  let points = detect(0.3);
  if (points.length < 200) return null;
  fit(points, false);
  points = detect(0.22);
  if (points.length < 200) return null;
  fit(points, true);
  points = detect(0.16);
  if (points.length < 200) return null;
  const { residuals, weights } = fit(points, true);

  const used = residuals.filter((_, index) => weights[index] > 0);
  const ringIds = new Set(points.filter((_, index) => weights[index] > 0).map((point) => point.ringIndex));
  const raysPerRing = (RING_FIT_RAYS * (90 - 2 * RING_FIT_AXIS_GAP_DEG)) / 90;
  if (ringIds.size < 3 || used.length < raysPerRing * 2) return null;
  const rmsMm = Math.sqrt(used.reduce((sum, value) => sum + value * value, 0) / used.length);
  if (rmsMm > RING_FIT_MAX_RMS_MM) return null;
  // Bord extérieur des lignes imprimées, par rapport aux rayons officiels : milieu de la
  // ligne (décalage commun ajusté) plus une demi-épaisseur. Au décompte, un plomb qui
  // touche la ligne prend la valeur supérieure.
  const widths = points
    .filter((_, index) => weights[index] > 0)
    .map((point) => point.lineWidthMm)
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const lineWidthMm = widths.length
    ? Math.min(RING_LINE_MAX_WIDTH_MM, widths[Math.floor(widths.length / 2)])
    : 0;
  const lineEdgeMm = Math.max(-RING_LINE_MAX_WIDTH_MM, Math.min(RING_LINE_MAX_WIDTH_MM, lineOffsetMm + lineWidthMm / 2));

  // Image entière → millimètres : image → canevas → travail → mm.
  const imageToCanvas = [scale, 0, -sourceX * scale - 0.5, 0, scale, -sourceY * scale - 0.5, 0, 0, 1];
  const toMm = normalizeHomography(multiplyHomography(model, multiplyHomography(toWork, imageToCanvas)));
  const fromMm = invertHomography(toMm);
  if (!fromMm) return null;
  const center = applyHomography(fromMm, 0, 0);
  // Échelle locale au centre (px par mm), pour l’affichage et la détection des trous.
  const alongX = applyHomography(fromMm, 1, 0);
  const alongY = applyHomography(fromMm, 0, 1);
  const pxPerMmX = Math.hypot(alongX.x - center.x, alongX.y - center.y);
  const pxPerMmY = Math.hypot(alongY.x - center.x, alongY.y - center.y);
  if (Math.abs(pxPerMmX / pxPerMm - 1) > 0.08) return null;
  return {
    center,
    radiusScaleY: pxPerMmY / pxPerMmX,
    pxPerMm: pxPerMmX,
    toMm,
    ringCount: ringIds.size,
    pointCount: used.length,
    rmsMm,
    lineWidthMm,
    lineEdgeMm
  };
}



async function detectTargetCrop(target) {
  const image = await loadTargetImage(target);
  const geometry = detectTargetGeometry(target, image);
  return geometry ? geometry.crop : null;
}

function detectImpactComponents(target, image, geometry, maxShots) {
  const width = Math.min(800, target.width);
  const height = Math.max(1, Math.round(target.height * width / target.width));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("L’image n’est pas prête pour l’analyse.");
  context.drawImage(image, 0, 0, width, height);

  const pixels = context.getImageData(0, 0, width, height).data;
  const scaleX = width / target.width;
  const scaleY = height / target.height;
  const centerX = geometry.center.x * scaleX;
  const centerY = geometry.center.y * scaleY;
  // Zone de recherche : jusqu’au centre d’un plomb qui touche encore le cercle 1.
  const searchFactor = Math.max(1.04, 1 + (disciplineOf(target).pelletRadiusMm * 1.2) / disciplineOf(target).outerRingRadiusMm);
  const radiusX = geometry.outerRadiusPx * scaleX * searchFactor;
  const stretchY = geometry.radiusScaleY || 1;
  const radiusY = geometry.outerRadiusPx * scaleY * stretchY * searchFactor;
  const blackRadius = geometry.blackRadiusPx * scaleX;
  // Distance au centre corrigée de l’étirement vertical du scan.
  const radialDistanceOf = (x, y) => Math.hypot(x - centerX, (y - centerY) / stretchY);
  const discipline = disciplineOf(target);
  const pixelsPerMm = (geometry.outerRadiusPx / discipline.outerRingRadiusMm) * scaleX;
  const expectedHoleRadius = discipline.pelletRadiusMm * pixelsPerMm;
  const expectedHoleArea = Math.PI * expectedHoleRadius ** 2;
  const fullHoleRadiusPx = discipline.pelletRadiusMm * geometry.outerRadiusPx / discipline.outerRingRadiusMm;
  const scoringRingRadii = Array.from({ length: 10 }, (_, index) =>
    ringRadiusMm(discipline, index + 1) * pixelsPerMm);
  const minimumArea = Math.max(14, expectedHoleArea * 0.18);
  const pixelCount = width * height;
  const visited = new Uint8Array(pixelCount);
  const queue = new Int32Array(pixelCount);
  const components = [];
  const integralWidth = width + 1;
  const luminanceIntegral = new Float64Array(integralWidth * (height + 1));
  for (let y = 0; y < height; y += 1) {
    let rowLuminance = 0;
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      rowLuminance += 0.299 * pixels[offset] + 0.587 * pixels[offset + 1] + 0.114 * pixels[offset + 2];
      luminanceIntegral[(y + 1) * integralWidth + x + 1] =
        luminanceIntegral[y * integralWidth + x + 1] + rowLuminance;
    }
  }
  const contrastRadius = Math.max(2, Math.round(expectedHoleRadius * 2.5));

  // Sur un scanner à défilement, le fond derrière le carton est noir : un trou dans
  // le disque noir y apparaît alors plus noir encore que l’encre, et sans grain.
  // On retient les pixels nettement plus sombres que le noir imprimé typique.
  const bullSamples = [];
  for (let y = Math.max(0, Math.floor(centerY - blackRadius * stretchY)); y <= Math.min(height - 1, centerY + blackRadius * stretchY); y += 2) {
    for (let x = Math.max(0, Math.floor(centerX - blackRadius)); x <= Math.min(width - 1, centerX + blackRadius); x += 2) {
      if (radialDistanceOf(x, y) > blackRadius * 0.85) continue;
      const offset = (y * width + x) * 4;
      bullSamples.push(0.299 * pixels[offset] + 0.587 * pixels[offset + 1] + 0.114 * pixels[offset + 2]);
    }
  }
  bullSamples.sort((a, b) => a - b);
  const bullLuminance = bullSamples.length ? bullSamples[Math.floor(bullSamples.length / 2)] : 0;
  const darkHoleLuminance = bullLuminance >= DARK_HOLE_MIN_BULL_LUMINANCE
    ? bullLuminance * DARK_HOLE_LUMINANCE_RATIO
    : -1;

  function localLuminance(x, y) {
    x = Math.round(x);
    y = Math.round(y);
    const left = Math.max(0, x - contrastRadius);
    const right = Math.min(width - 1, x + contrastRadius);
    const top = Math.max(0, y - contrastRadius);
    const bottom = Math.min(height - 1, y + contrastRadius);
    const topOffset = top * integralWidth;
    const bottomOffset = (bottom + 1) * integralWidth;
    const total = luminanceIntegral[bottomOffset + right + 1]
      - luminanceIntegral[topOffset + right + 1]
      - luminanceIntegral[bottomOffset + left]
      + luminanceIntegral[topOffset + left];
    return total / ((right - left + 1) * (bottom - top + 1));
  }

  // Polarité des pixels candidats : un trou clair ne doit jamais être relié
  // à une ligne sombre (sinon il est écarté avec l’anneau imprimé).
  const DARK = 1;
  const BRIGHT = 2;

  function impactPixelPolarity(index) {
    const x = index % width;
    const y = Math.floor(index / width);
    const dx = (x - centerX) / radiusX;
    const dy = (y - centerY) / radiusY;
    if (dx * dx + dy * dy > 1) return 0;
    const offset = index * 4;
    const red = pixels[offset];
    const green = pixels[offset + 1];
    const blue = pixels[offset + 2];
    const bullRadial = radialDistanceOf(x, y);
    const insideBlackBull = bullRadial <= blackRadius;
    const luminance = 0.299 * red + 0.587 * green + 0.114 * blue;
    // Près du bord du disque noir, l’encre déborde parfois du bord calculé (carton un peu
    // déformé) et passerait pour un trou sombre sur le papier : un pixel sombre n’y est
    // retenu que s’il est franchement plus noir que l’encre (fond de scanner).
    const nearBullEdge = bullRadial > blackRadius * (1 - BULL_EDGE_MARGIN)
      && bullRadial <= blackRadius * (1 + BULL_EDGE_MARGIN);
    if (nearBullEdge && luminance <= darkHoleLuminance) return DARK;
    const radialDistance = Math.hypot(x - centerX, y - centerY) || 1;
    const backgroundLuminance = insideBlackBull
      ? localLuminance(x, y)
      : localLuminance(
        x + ((x - centerX) / radialDistance) * contrastRadius,
        y + ((y - centerY) / radialDistance) * contrastRadius
      );
    const contrast = luminance - backgroundLuminance;
    if (insideBlackBull) {
      if (contrast >= Math.max(16, backgroundLuminance * 0.2)) return BRIGHT;
      return luminance <= darkHoleLuminance ? DARK : 0;
    }
    const contrastThreshold = Math.max(24, backgroundLuminance * 0.16);
    const colorSpread = Math.max(red, green, blue) - Math.min(red, green, blue);
    if (contrast <= -contrastThreshold) return nearBullEdge ? 0 : DARK;
    return contrast >= contrastThreshold
      && (backgroundLuminance < 175 || Math.min(red, green, blue) > 175)
      && colorSpread <= Math.max(18, luminance * 0.1)
      ? BRIGHT
      : 0;
  }

  const candidateMask = new Uint8Array(pixelCount);
  for (let index = 0; index < pixelCount; index += 1) {
    candidateMask[index] = impactPixelPolarity(index);
  }

  const openedMask = new Uint8Array(pixelCount);
  // Ouverture morphologique sur toute la zone des anneaux : elle retire les lignes et
  // chiffres imprimés, assez fins, qui sinon relieraient un trou sombre du papier à
  // tout un anneau (le trou serait alors écarté avec l’anneau).
  const bullMaskRadius = Math.max(blackRadius * 1.08, radiusX);
  const bullLeft = Math.max(0, Math.floor(centerX - bullMaskRadius));
  const bullRight = Math.min(width - 1, Math.ceil(centerX + bullMaskRadius));
  const bullTop = Math.max(0, Math.floor(centerY - bullMaskRadius * stretchY));
  const bullBottom = Math.min(height - 1, Math.ceil(centerY + bullMaskRadius * stretchY));
  for (let y = bullTop; y <= bullBottom; y += 1) {
    for (let x = bullLeft; x <= bullRight; x += 1) {
      if (radialDistanceOf(x, y) > bullMaskRadius) continue;
      const polarity = candidateMask[y * width + x];
      if (!polarity) continue;
      let allNeighborsDetected = true;
      for (let offsetY = -BULL_MORPHOLOGY_RADIUS; offsetY <= BULL_MORPHOLOGY_RADIUS && allNeighborsDetected; offsetY += 1) {
        for (let offsetX = -BULL_MORPHOLOGY_RADIUS; offsetX <= BULL_MORPHOLOGY_RADIUS; offsetX += 1) {
          const neighborX = x + offsetX;
          const neighborY = y + offsetY;
          if (neighborX < 0 || neighborX >= width || neighborY < 0 || neighborY >= height
            || candidateMask[neighborY * width + neighborX] !== polarity) {
            allNeighborsDetected = false;
            break;
          }
        }
      }
      if (allNeighborsDetected) openedMask[y * width + x] = polarity;
    }
  }

  for (let y = bullTop; y <= bullBottom; y += 1) {
    for (let x = bullLeft; x <= bullRight; x += 1) {
      const index = y * width + x;
      if (radialDistanceOf(x, y) > bullMaskRadius) continue;
      let openedNeighborPolarity = 0;
      for (let offsetY = -BULL_MORPHOLOGY_RADIUS; offsetY <= BULL_MORPHOLOGY_RADIUS && !openedNeighborPolarity; offsetY += 1) {
        for (let offsetX = -BULL_MORPHOLOGY_RADIUS; offsetX <= BULL_MORPHOLOGY_RADIUS; offsetX += 1) {
          const neighborX = x + offsetX;
          const neighborY = y + offsetY;
          if (neighborX >= 0 && neighborX < width && neighborY >= 0 && neighborY < height
            && openedMask[neighborY * width + neighborX]) {
            openedNeighborPolarity = openedMask[neighborY * width + neighborX];
            break;
          }
        }
      }
      candidateMask[index] = openedNeighborPolarity;
    }
  }

  for (let start = 0; start < pixelCount; start += 1) {
    if (visited[start]) continue;
    visited[start] = 1;
    const polarity = candidateMask[start];
    if (!polarity) continue;

    let head = 0;
    let tail = 0;
    let sumX = 0;
    let sumY = 0;
    let sumRadius = 0;
    let sumRadiusSquared = 0;
    let minX = width;
    let minY = height;
    let maxX = 0;
    let maxY = 0;
    queue[tail] = start;
    tail += 1;

    while (head < tail) {
      const current = queue[head];
      head += 1;
      const x = current % width;
      const y = Math.floor(current / width);
      sumX += x;
      sumY += y;
      const radiusFromCenter = radialDistanceOf(x, y);
      sumRadius += radiusFromCenter;
      sumRadiusSquared += radiusFromCenter ** 2;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);

      const left = x > 0 ? current - 1 : -1;
      const right = x + 1 < width ? current + 1 : -1;
      const above = y > 0 ? current - width : -1;
      const below = y + 1 < height ? current + width : -1;
      const neighbours = [
        left, right, above, below,
        left >= 0 && y > 0 ? left - width : -1,
        right >= 0 && y > 0 ? right - width : -1,
        left >= 0 && y + 1 < height ? left + width : -1,
        right >= 0 && y + 1 < height ? right + width : -1
      ];
      neighbours.forEach((neighbour) => {
        if (neighbour < 0 || visited[neighbour] || candidateMask[neighbour] !== polarity) return;
        visited[neighbour] = 1;
        queue[tail] = neighbour;
        tail += 1;
      });
    }

    const boxWidth = maxX - minX + 1;
    const boxHeight = maxY - minY + 1;
    if (tail < minimumArea || tail / (boxWidth * boxHeight) < 0.18) continue;
    const componentCenterX = sumX / tail;
    const componentCenterY = sumY / tail;
    const meanRadius = sumRadius / tail;
    const radialDeviation = Math.sqrt(Math.max(0, sumRadiusSquared / tail - meanRadius ** 2));
    const ringTolerance = Math.max(1.5, expectedHoleRadius * 0.2);
    const isScoringRing = scoringRingRadii.some((radius) => Math.abs(meanRadius - radius) <= ringTolerance)
      && radialDeviation <= ringTolerance;
    if (isScoringRing) continue;
    components.push({
      area: tail,
      centerX: componentCenterX,
      centerY: componentCenterY,
      boxWidth,
      boxHeight,
      density: tail / (boxWidth * boxHeight),
      polarity: polarity === BRIGHT ? "bright" : "dark",
      pixels: Array.from(queue.subarray(0, tail))
    });
  }

  const shots = [];
  let mergedCount = 0;
  let ignoredCount = 0;
  // Annotations au crayon (scores notés sur le carton) : une petite zone sombre plus
  // claire que l’encre du disque noir n’est pas un trou, qui montre le fond du scanner
  // ou ce qui est derrière le carton.
  for (let index = components.length - 1; index >= 0; index -= 1) {
    const component = components[index];
    if (component.polarity !== "dark" || component.area >= expectedHoleArea * PENCIL_MAX_AREA_FRACTION) continue;
    const luminances = component.pixels
      .map((pixel) => 0.299 * pixels[pixel * 4] + 0.587 * pixels[pixel * 4 + 1] + 0.114 * pixels[pixel * 4 + 2])
      .sort((a, b) => a - b);
    if (luminances[Math.floor(luminances.length / 2)] > bullLuminance) components.splice(index, 1);
  }

  // Sur fond de scanner noir, le papier arraché au bord d’un trou ressort clair sur
  // l’encre : ce lambeau formerait un second « trou clair » collé au vrai trou. Une
  // zone claire qui touche une zone sombre lui est donc rattachée.
  const darkLabels = new Int32Array(pixelCount).fill(-1);
  components.forEach((component, index) => {
    if (component.polarity === "dark") component.pixels.forEach((pixel) => { darkLabels[pixel] = index; });
  });
  const flapReach = 2;
  for (let index = components.length - 1; index >= 0; index -= 1) {
    const flap = components[index];
    if (flap.polarity !== "bright") continue;
    let owner = -1;
    for (const pixel of flap.pixels) {
      const x = pixel % width;
      const y = Math.floor(pixel / width);
      for (let dy = -flapReach; dy <= flapReach && owner < 0; dy += 1) {
        for (let dx = -flapReach; dx <= flapReach; dx += 1) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          if (darkLabels[ny * width + nx] >= 0) {
            owner = darkLabels[ny * width + nx];
            break;
          }
        }
      }
      if (owner >= 0) break;
    }
    if (owner < 0) continue;
    const hole = components[owner];
    hole.pixels = hole.pixels.concat(flap.pixels);
    flap.pixels.forEach((pixel) => { darkLabels[pixel] = owner; });
    let sumX = 0;
    let sumY = 0;
    let minX = width;
    let minY = height;
    let maxX = 0;
    let maxY = 0;
    hole.pixels.forEach((pixel) => {
      const x = pixel % width;
      const y = Math.floor(pixel / width);
      sumX += x;
      sumY += y;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    });
    hole.area = hole.pixels.length;
    hole.centerX = sumX / hole.area;
    hole.centerY = sumY / hole.area;
    hole.boxWidth = maxX - minX + 1;
    hole.boxHeight = maxY - minY + 1;
    hole.density = hole.area / (hole.boxWidth * hole.boxHeight);
    components.splice(index, 1);
    // Les indices des zones suivantes ont changé : on refait l’étiquetage.
    darkLabels.fill(-1);
    components.forEach((component, label) => {
      if (component.polarity === "dark") component.pixels.forEach((pixel) => { darkLabels[pixel] = label; });
    });
  }

  // Rayon visible d’un trou isolé, mesuré sur les trous compacts de ce carton (le papier
  // se referme un peu : il est souvent plus petit que le plomb).
  const compactRadii = components
    .filter((component) => component.density >= 0.65
      && Math.max(component.boxWidth / component.boxHeight, component.boxHeight / component.boxWidth) <= 1.3
      && component.area >= expectedHoleArea * 0.5 && component.area <= expectedHoleArea * 1.3)
    .map((component) => Math.sqrt(component.area / (Math.PI * stretchY)))
    .sort((a, b) => a - b);
  const holeRadius = compactRadii.length
    ? compactRadii[Math.floor(compactRadii.length / 2)]
    : expectedHoleRadius * 0.95;
  const candidates = components.map((component) => {
    const estimatedCount = Math.max(1, Math.round(component.area / (expectedHoleArea * HOLE_AREA_ESTIMATE_FACTOR)));
    const aspectRatio = Math.max(component.boxWidth / component.boxHeight, component.boxHeight / component.boxWidth);
    if (estimatedCount > MAX_SPLIT_SHOTS_PER_COMPONENT
      || aspectRatio > (estimatedCount === 1 ? MAX_SINGLE_HOLE_ASPECT_RATIO : 4)) {
      ignoredCount += 1;
      return null;
    }
    return {
      component,
      estimatedCount: 1,
      fits: [null, fitHoleDiscs(component, 1, width, holeRadius, stretchY)],
      confidence: component.density / Math.sqrt(aspectRatio)
    };
  }).filter(Boolean).sort((a, b) => b.confidence - a.confidence);

  // Nombre de plombs par trou : chaque zone en compte d’abord un. Tant qu’il reste des
  // plombs à placer, on en ajoute un là où un cercle de plus explique le mieux la forme
  // du trou (trous qui se chevauchent). Un trou à peine plus grand qu’un plomb n’en
  // reçoit pas un second : le cercle ajouté déborderait sur l’encre ou le papier.
  const discArea = Math.PI * holeRadius * holeRadius * stretchY;
  let budget = maxShots - candidates.length;
  while (budget > 0) {
    let best = null;
    let bestGain = discArea * DISC_SPLIT_MIN_GAIN;
    candidates.forEach((candidate) => {
      const next = candidate.estimatedCount + 1;
      if (next > MAX_SPLIT_SHOTS_PER_COMPONENT) return;
      if (!candidate.fits[next]) candidate.fits[next] = fitHoleDiscs(candidate.component, next, width, holeRadius, stretchY);
      const gain = candidate.fits[next].score - candidate.fits[candidate.estimatedCount].score;
      if (gain > bestGain) {
        best = candidate;
        bestGain = gain;
      }
    });
    if (!best) break;
    best.estimatedCount += 1;
    budget -= 1;
  }

  let surplusCount = 0;
  candidates.forEach(({ component, estimatedCount }) => {
    const detectedCount = Math.min(estimatedCount, maxShots - shots.length);
    if (detectedCount === 0) {
      surplusCount += 1;
      return;
    }
    if (detectedCount > 1) mergedCount += 1;
    const componentShots = detectedCount > 1
      ? candidates.find((candidate) => candidate.component === component).fits[detectedCount].centers.map((center) => ({
        x: (center.x + 0.5) / scaleX,
        y: (center.y + 0.5) / scaleY,
        uncertaintyReason: "Centre estimé dans un groupe d’impacts fusionnés."
      }))
      : splitImpactComponent(component, 1, width, scaleX, scaleY);
    if (detectedCount === 1) {
      const refined = refineHoleCenter(image, componentShots[0], component.polarity, fullHoleRadiusPx,
        bullLuminance, geometry.blackRadiusPx, geometry, stretchY);
      if (refined) componentShots[0] = { ...componentShots[0], ...refined };
    }
    shots.push(...componentShots);
  });

  return {
    shots,
    componentCount: components.length,
    mergedCount,
    ignoredCount,
    surplusCount
  };
}

const HOLE_REFINE_WINDOW_FACTOR = 1.7;
const HOLE_REFINE_MAX_SIDE_PX = 400;
const HOLE_REFINE_LEVEL_FRACTION = 0.4;
const HOLE_REFINE_NOISE_FACTOR = 4;
const HOLE_REFINE_MIN_FRACTION = 0.12;

// Recalcule le centre d’un trou isolé du disque noir sur l’image à pleine
// résolution. La détection par contraste local ne garde que la partie la plus
// nette du trou : sur un scanner à plat, l’ombre grise un côté du trou et
// décale ce centre de plusieurs dixièmes de millimètre. Ici, tout pixel qui se
// distingue nettement du grain de l’encre voisine est compté, ombre comprise ;
// les anneaux imprimés, trop fins, sont écartés par une ouverture morphologique.
function refineHoleCenter(image, point, polarity, holeRadiusPx, bullLuminance, bullRadiusPx, geometry, stretchY) {
  const radialDistance = Math.hypot(point.x - geometry.center.x, (point.y - geometry.center.y) / stretchY);
  if (radialDistance + holeRadiusPx * 1.2 > bullRadiusPx) return null;

  const half = holeRadiusPx * HOLE_REFINE_WINDOW_FACTOR;
  const sourceX = Math.max(0, Math.floor(point.x - half));
  const sourceY = Math.max(0, Math.floor(point.y - half * stretchY));
  const sourceWidth = Math.min(image.naturalWidth || image.width, Math.ceil(point.x + half)) - sourceX;
  const sourceHeight = Math.min(image.naturalHeight || image.height, Math.ceil(point.y + half * stretchY)) - sourceY;
  if (sourceWidth < 8 || sourceHeight < 8) return null;
  const scale = Math.min(1, HOLE_REFINE_MAX_SIDE_PX / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(image, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, width, height);
  const pixels = context.getImageData(0, 0, width, height).data;

  const radius = holeRadiusPx * scale;
  // Indices de pixels du canevas : le pixel j a son centre en j + 0,5.
  const centerX = (point.x - sourceX) * scale - 0.5;
  const centerY = (point.y - sourceY) * scale - 0.5;
  const insideWindow = (x, y) =>
    Math.hypot(x - centerX, (y - centerY) / stretchY) <= radius * HOLE_REFINE_WINDOW_FACTOR;
  const luminance = new Float32Array(width * height);
  const holeValues = [];
  const inkValues = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      const offset = index * 4;
      const red = pixels[offset];
      const green = pixels[offset + 1];
      const blue = pixels[offset + 2];
      luminance[index] = 0.299 * red + 0.587 * green + 0.114 * blue;
      if (Math.hypot(x - centerX, (y - centerY) / stretchY) <= radius * 0.6) holeValues.push(luminance[index]);
      else if (insideWindow(x, y) && Math.hypot(x - centerX, (y - centerY) / stretchY) >= radius * 1.3) inkValues.push(luminance[index]);
    }
  }
  if (holeValues.length < 10 || inkValues.length < 10) return null;
  holeValues.sort((a, b) => a - b);
  inkValues.sort((a, b) => a - b);
  const holeLevel = polarity === "bright"
    ? holeValues[Math.floor(holeValues.length * 0.9)]
    : holeValues[Math.floor(holeValues.length * 0.1)];
  // Niveau et grain de l’encre mesurés autour du trou (l’éclairage d’une photo varie
  // d’un endroit à l’autre) ; les anneaux imprimés, clairs, tombent dans la moitié haute.
  const inkLevel = inkValues[Math.floor(inkValues.length * 0.4)];
  const inkNoise = inkLevel - inkValues[Math.floor(inkValues.length * 0.1)];
  const contrast = Math.abs(holeLevel - inkLevel);
  if (contrast < 3) return null;
  // Seuil juste au-dessus du grain de l’encre : l’ombre portée par la tranche du carton
  // assombrit un côté du trou presque jusqu’au noir, et doit compter dans le trou.
  const margin = Math.min(
    HOLE_REFINE_LEVEL_FRACTION * contrast,
    Math.max(HOLE_REFINE_NOISE_FACTOR * inkNoise, HOLE_REFINE_MIN_FRACTION * contrast, 4)
  );
  const threshold = inkLevel + Math.sign(holeLevel - inkLevel) * margin;
  const rawMask = new Uint8Array(width * height);
  for (let index = 0; index < rawMask.length; index += 1) {
    rawMask[index] = polarity === "bright" ? luminance[index] >= threshold : luminance[index] <= threshold;
  }
  // Ouverture morphologique (érosion puis dilatation, carré séparable) : retire les
  // structures plus fines qu'un cinquième du rayon du trou, comme les anneaux imprimés,
  // sans écarter un lambeau de papier resté dans le trou.
  const filterRuns = (source, size, keepIfAll) => {
    const horizontal = new Uint8Array(source.length);
    const result = new Uint8Array(source.length);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        let value = keepIfAll ? 1 : 0;
        for (let k = -size; k <= size; k += 1) {
          const nx = x + k;
          const inside = nx >= 0 && nx < width ? source[y * width + nx] : 0;
          if (keepIfAll && !inside) { value = 0; break; }
          if (!keepIfAll && inside) { value = 1; break; }
        }
        horizontal[y * width + x] = value;
      }
    }
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        let value = keepIfAll ? 1 : 0;
        for (let k = -size; k <= size; k += 1) {
          const ny = y + k;
          const inside = ny >= 0 && ny < height ? horizontal[ny * width + x] : 0;
          if (keepIfAll && !inside) { value = 0; break; }
          if (!keepIfAll && inside) { value = 1; break; }
        }
        result[y * width + x] = value;
      }
    }
    return result;
  };
  const openingSize = Math.max(1, Math.round(radius * 0.1));
  const holeMask = filterRuns(filterRuns(rawMask, openingSize, true), openingSize, false);
  const belongsToHole = (index) => holeMask[index] === 1;

  // Croissance de région depuis le pixel du trou le plus proche du centre estimé.
  let seed = -1;
  let seedDistance = Infinity;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const distance = Math.hypot(x - centerX, y - centerY);
      if (distance <= radius * 0.5 && distance < seedDistance && belongsToHole(y * width + x)) {
        seed = y * width + x;
        seedDistance = distance;
      }
    }
  }
  if (seed < 0) return null;
  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;
  let sumX = 0;
  let sumY = 0;
  queue[tail++] = seed;
  visited[seed] = 1;
  while (head < tail) {
    const current = queue[head++];
    const x = current % width;
    const y = Math.floor(current / width);
    sumX += x;
    sumY += y;
    [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]].forEach(([nx, ny]) => {
      if (nx < 0 || ny < 0 || nx >= width || ny >= height || !insideWindow(nx, ny)) return;
      const neighbour = ny * width + nx;
      if (visited[neighbour] || !belongsToHole(neighbour)) return;
      visited[neighbour] = 1;
      queue[tail++] = neighbour;
    });
  }

  const expectedArea = Math.PI * radius * radius * stretchY;
  if (tail < expectedArea * 0.4 || tail > expectedArea * 1.8) return null;
  const refinedX = sourceX + (sumX / tail + 0.5) / scale;
  const refinedY = sourceY + (sumY / tail + 0.5) / scale;
  if (Math.hypot(refinedX - point.x, refinedY - point.y) > holeRadiusPx * 0.6) return null;
  return { x: refinedX, y: refinedY };
}


// Place « count » cercles de la taille d’un trou pour recouvrir au mieux la zone :
// score = pixels de la zone recouverts − 1,5 × pixels recouverts hors de la zone.
// Départ : répartition le long de l’axe principal, puis recherche locale.
function fitHoleDiscs(component, count, width, holeRadius, stretchY) {
  const points = component.pixels.map((pixel) => ({ x: pixel % width, y: Math.floor(pixel / width) }));
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  points.forEach((point) => {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  });
  const margin = Math.ceil(holeRadius * stretchY) + 3;
  const left = minX - margin;
  const top = minY - margin;
  const gridWidth = maxX - minX + 1 + 2 * margin;
  const gridHeight = maxY - minY + 1 + 2 * margin;
  const inside = new Uint8Array(gridWidth * gridHeight);
  points.forEach((point) => { inside[(point.y - top) * gridWidth + point.x - left] = 1; });
  const radiusSquared = holeRadius * holeRadius;
  const scoreOf = (centers) => {
    let covered = 0;
    let outside = 0;
    for (let y = 0; y < gridHeight; y += 1) {
      for (let x = 0; x < gridWidth; x += 1) {
        const px = x + left;
        const py = y + top;
        let hit = false;
        for (let index = 0; index < centers.length && !hit; index += 1) {
          const dx = px - centers[index].x;
          const dy = (py - centers[index].y) / stretchY;
          if (dx * dx + dy * dy <= radiusSquared) hit = true;
        }
        if (!hit) continue;
        if (inside[y * gridWidth + x]) covered += 1;
        else outside += 1;
      }
    }
    return covered - 1.5 * outside;
  };
  let centers = splitImpactComponent(component, count, width, 1, 1)
    .map((center) => ({ x: center.x - 0.5, y: center.y - 0.5 }));
  let score = scoreOf(centers);
  const directions = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  [3, 1.5, 0.75, 0.4].forEach((step) => {
    for (let pass = 0; pass < 25; pass += 1) {
      let improved = false;
      for (let index = 0; index < centers.length; index += 1) {
        for (const [dx, dy] of directions) {
          const moved = centers.slice();
          moved[index] = { x: centers[index].x + dx * step, y: centers[index].y + dy * step };
          const movedScore = scoreOf(moved);
          if (movedScore > score) {
            centers = moved;
            score = movedScore;
            improved = true;
          }
        }
      }
      if (!improved) break;
    }
  });
  return { centers, score };
}

function splitImpactComponent(component, count, width, scaleX, scaleY) {
  const points = component.pixels.map((pixel) => ({
    x: pixel % width,
    y: Math.floor(pixel / width)
  }));
  const meanX = component.centerX;
  const meanY = component.centerY;
  if (count === 1) return [{ x: (meanX + 0.5) / scaleX, y: (meanY + 0.5) / scaleY }];

  let varianceX = 0;
  let varianceY = 0;
  let covariance = 0;
  points.forEach((point) => {
    const dx = point.x - meanX;
    const dy = point.y - meanY;
    varianceX += dx * dx;
    varianceY += dy * dy;
    covariance += dx * dy;
  });
  const angle = 0.5 * Math.atan2(2 * covariance, varianceX - varianceY);
  const axisX = Math.cos(angle);
  const axisY = Math.sin(angle);
  let minimum = Infinity;
  let maximum = -Infinity;
  points.forEach((point) => {
    const projection = (point.x - meanX) * axisX + (point.y - meanY) * axisY;
    minimum = Math.min(minimum, projection);
    maximum = Math.max(maximum, projection);
  });
  let centers = Array.from({ length: count }, (_, index) => {
    const projection = minimum + ((index + 0.5) / count) * (maximum - minimum);
    return { x: meanX + projection * axisX, y: meanY + projection * axisY };
  });

  for (let iteration = 0; iteration < 12; iteration += 1) {
    const sums = Array.from({ length: count }, () => ({ x: 0, y: 0, count: 0 }));
    points.forEach((point) => {
      let nearest = 0;
      let nearestDistance = Infinity;
      centers.forEach((center, index) => {
        const distance = (point.x - center.x) ** 2 + (point.y - center.y) ** 2;
        if (distance < nearestDistance) {
          nearest = index;
          nearestDistance = distance;
        }
      });
      sums[nearest].x += point.x;
      sums[nearest].y += point.y;
      sums[nearest].count += 1;
    });
    centers = centers.map((center, index) => sums[index].count
      ? { x: sums[index].x / sums[index].count, y: sums[index].y / sums[index].count }
      : center);
  }

  return centers.map((center) => ({
    x: (center.x + 0.5) / scaleX,
    y: (center.y + 0.5) / scaleY,
    uncertaintyReason: "Centre estimé dans un groupe d’impacts fusionnés."
  }));
}

async function analyzeTarget() {
  const target = activeTarget();
  if (!target || state.analysisBusy || state.cropMode) return;
  if (target.center || target.outerRadiusPx || target.shots.length) {
    if (!window.confirm("Remplacer le calibrage et les impacts déjà indiqués pour ce carton ?")) return;
  }

  state.analysisBusy = true;
  render();
  try {
    showToast(await runTargetAnalysis(target));
    state.mode = "shots";
    state.cursorPoint = null;
  } catch (error) {
    showToast(`Analyse impossible : ${error.message}`);
  } finally {
    state.analysisBusy = false;
    render();
  }
}

// Calibre la cible et repère les impacts ; renvoie le message de synthèse.
async function runTargetAnalysis(target) {
  const image = await loadTargetImage(target);
  const geometry = detectTargetGeometry(target, image);
  if (!geometry) {
    throw new Error("Disque noir introuvable. Essayez un scan plus contrasté ou calibrez manuellement.");
  }
  {
    const expected = expectedShotsFor(target);
    const detections = detectImpactComponents(target, image, geometry, expected);
    target.center = geometry.center;
    target.outerRadiusPx = geometry.outerRadiusPx;
    target.radiusScaleY = geometry.radiusScaleY || 1;
    target.projection = geometry.projection || null;
    target.shots = detections.shots;
    markTargetChanged(target);
    const zones = detections.componentCount;
    const shots = detections.shots.length;
    const ignoredWarning = detections.ignoredCount
      ? ` ${detections.ignoredCount} zones trop grandes ou peu plausibles ont été écartées ; ajoutez manuellement tout impact manquant.`
      : "";
    const surplusWarning = detections.surplusCount
      ? ` ${detections.surplusCount} autre(s) zone(s) moins nettes ont été écartées pour s’en tenir à ${expected} plombs ; si un repère est faux, supprimez-le et pointez le bon trou.`
      : "";
    const mergedWarning = detections.mergedCount === 1
      ? " 1 zone étendue a été séparée approximativement en plusieurs impacts."
      : ` ${detections.mergedCount} zones étendues ont été séparées approximativement en plusieurs impacts.`;
    const calibrationLabel = geometry.ringCount
      ? ` Cible calée sur ${geometry.ringCount} anneaux imprimés${geometry.projection && geometry.projection.rmsMm > RING_FIT_GOOD_RMS_MM
        ? ` ; carton déformé (écart moyen aux anneaux ${geometry.projection.rmsMm.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} mm) : précision réduite, vérifiez les dixièmes`
        : ""}.`
      : " Cible calée sur le disque noir (anneaux peu lisibles).";
    const countLabel = shots === expected
      ? `${shots}/${expected} plombs repérés.`
      : `${shots}/${expected} plombs repérés : ajoutez manuellement ${expected - shots === 1 ? "le tir manquant" : `les ${expected - shots} tirs manquants`}.`;
    target.analysisNote = shots === 0
      ? `Cible calibrée, mais aucun impact plausible n’a été retenu. ${expected === 1 ? "Ajoutez le tir manuellement." : `Ajoutez les ${expected} tirs manuellement.`}${ignoredWarning}${calibrationLabel}`
      : `${countLabel} (${zones} zones contrastées analysées.)${detections.mergedCount > 0 ? mergedWarning : ""}${surplusWarning}${ignoredWarning} Vérifiez les marqueurs avant d’enregistrer.${calibrationLabel}`;
    return shots === 0
      ? "Aucun impact plausible détecté ; ajoutez-les manuellement."
      : shots === expected
        ? `${shots}/${expected} impacts proposés ; vérifiez les repères.`
        : `${shots}/${expected} impacts trouvés ; complétez les tirs manquants.`;
  }
}

function scoresFor(target) {
  return target.shots.map((point) => scoreShot(target, point)).filter(Boolean);
}

function hasScoredShots(target) {
  return Boolean(target && target.center && target.outerRadiusPx && target.shots.length > 0);
}

// Toute modification du pointage autorise à nouveau l’enregistrement / l’ajout au match.
function markTargetChanged(target) {
  target.savedSeriesId = null;
  target.matchSeriesId = null;
}

function isSeriesStillSaved(seriesId) {
  return Boolean(seriesId) && state.savedSeries.some((series) => series.id === seriesId);
}

function impactGroup(target) {
  if (target.shots.length < 2) return null;

  const center = target.shots.reduce((sum, point) => ({
    x: sum.x + point.x / target.shots.length,
    y: sum.y + point.y / target.shots.length
  }), { x: 0, y: 0 });
  const pelletRadius = pelletRadiusPx(target);
  const radius = target.shots.reduce((maximum, point) => Math.max(
    maximum,
    Math.hypot(point.x - center.x, point.y - center.y) + pelletRadius
  ), 0);

  return { center, radius };
}

function showToast(message) {
  elements.toast.textContent = message;
  elements.toast.classList.add("visible");
  window.clearTimeout(state.toastTimer);
  state.toastTimer = window.setTimeout(() => elements.toast.classList.remove("visible"), 3200);
}

function isSavedSeries(value) {
  return value !== null
    && typeof value === "object"
    && typeof value.id === "string"
    && typeof value.date === "string"
    && Number.isFinite(Date.parse(value.date))
    && typeof value.targetName === "string"
    && Number.isInteger(value.integerTotal)
    && Number.isFinite(value.decimalTotal)
    && Array.isArray(value.shots)
    && value.shots.every((shot) => Number.isInteger(shot.integer) && Number.isFinite(shot.decimal))
    && (value.cartonNumber === undefined || typeof value.cartonNumber === "string")
    && (value.matchId === undefined || typeof value.matchId === "string");
}

function isSavedMatch(value) {
  return value !== null
    && typeof value === "object"
    && typeof value.id === "string"
    && typeof value.date === "string"
    && Number.isFinite(Date.parse(value.date))
    && (value.status === "active" || value.status === "completed")
    && (value.cartonNumberStart === undefined
      ? value.cartonNumberEnd === undefined && value.nextCartonNumber === undefined
      : isCartonNumber(value.cartonNumberStart)
        && isCartonNumber(value.cartonNumberEnd)
        && Number(value.cartonNumberEnd) >= Number(value.cartonNumberStart)
        && (value.nextCartonNumber === null || isCartonNumber(value.nextCartonNumber)));
}

function isCartonNumber(value) {
  return typeof value === "string" && /^\d+$/.test(value) && Number.isSafeInteger(Number(value));
}

function hasMatchCartonRange(match) {
  return isCartonNumber(match.cartonNumberStart) && isCartonNumber(match.cartonNumberEnd);
}

function nextMatchCartonNumber(match) {
  if (!hasMatchCartonRange(match)) return undefined;
  return match.nextCartonNumber === undefined ? match.cartonNumberStart : match.nextCartonNumber;
}

function cartonNumberPaddingWidth(first, last) {
  const firstNumber = Number(first);
  const lastNumber = Number(last);
  const hasLeadingZero = first.length > String(firstNumber).length
    || last.length > String(lastNumber).length;
  return hasLeadingZero ? Math.max(first.length, last.length) : 0;
}

function incrementMatchCartonNumber(match, current) {
  const next = Number(current) + 1;
  if (next > Number(match.cartonNumberEnd)) return null;
  return String(next).padStart(
    cartonNumberPaddingWidth(match.cartonNumberStart, match.cartonNumberEnd),
    "0"
  );
}

function loadSavedData() {
  try {
    const stored = window.localStorage.getItem(SAVED_SERIES_KEY);
    if (!stored) return { series: [], matches: [] };
    const parsed = JSON.parse(stored);
    if (Array.isArray(parsed) && parsed.every(isSavedSeries)) {
      return { series: parsed, matches: [] };
    }
    if (parsed?.version !== 2
      || !Array.isArray(parsed.series)
      || !parsed.series.every(isSavedSeries)
      || !Array.isArray(parsed.matches)
      || !parsed.matches.every(isSavedMatch)) {
      throw new Error("Le format de l’historique est invalide.");
    }
    return { series: parsed.series, matches: parsed.matches };
  } catch (error) {
    state.savedSeriesLoadError = `Impossible de lire l’historique local : ${error.message}`;
    return { series: [], matches: [] };
  }
}

function persistSavedData(series, matches) {
  try {
    window.localStorage.setItem(SAVED_SERIES_KEY, JSON.stringify({ version: 2, series, matches }));
    return true;
  } catch (error) {
    showToast(`Impossible d’enregistrer les résultats dans ce navigateur : ${error.message}`);
    return false;
  }
}

function activeSavedMatch() {
  return state.savedMatches.find((match) => match.status === "active") || null;
}

function matchTotals(match) {
  const series = state.savedSeries.filter((item) => item.matchId === match.id);
  const shots = series.flatMap((item) => item.shots);
  return {
    seriesCount: series.length,
    shotCount: shots.length,
    integerTotal: shots.reduce((total, shot) => total + shot.integer, 0),
    decimalTotal: Math.round(shots.reduce((total, shot) => total + shot.decimal, 0) * 10) / 10
  };
}

function renderSavedSeries() {
  elements.savedCount.textContent = String(state.savedSeries.length);
  elements.exportSavedSeries.disabled = state.savedSeries.length === 0;
  elements.exportSavedSeriesCsv.disabled = state.savedSeries.length === 0;
  elements.savedList.replaceChildren();

  if (state.savedSeries.length === 0) {
    const empty = document.createElement("li");
    empty.className = "saved-list-empty";
    empty.textContent = "Aucune série enregistrée.";
    elements.savedList.appendChild(empty);
    return;
  }

  state.savedSeries.forEach((series) => {
    const row = document.createElement("li");
    row.className = "saved-entry";

    const details = document.createElement("div");
    details.className = "saved-entry-details";
    const name = document.createElement("strong");
    name.className = "saved-entry-name";
    name.textContent = series.cartonNumber
      ? `N° ${series.cartonNumber} · ${series.targetName}`
      : series.targetName;
    const date = document.createElement("span");
    date.className = "saved-entry-date";
    date.textContent = new Date(series.date).toLocaleString("fr-FR", {
      dateStyle: "short",
      timeStyle: "short"
    });
    details.append(name, date);
    const assignedMatch = state.savedMatches.find((match) => match.id === series.matchId);
    if (assignedMatch) {
      const matchLabel = document.createElement("span");
      matchLabel.className = "saved-entry-match";
      matchLabel.textContent = `Match du ${new Date(assignedMatch.date).toLocaleDateString("fr-FR")}`;
      details.appendChild(matchLabel);
    }

    const scores = document.createElement("div");
    scores.className = "saved-entry-scores";
    const integer = document.createElement("strong");
    integer.textContent = String(series.integerTotal);
    const decimal = document.createElement("span");
    decimal.textContent = formatDecimal(series.decimalTotal);
    const shotCount = document.createElement("small");
    shotCount.textContent = `${series.shots.length} tirs`;
    scores.append(integer, decimal, shotCount);

    const remove = document.createElement("button");
    remove.className = "shot-remove saved-entry-remove";
    remove.type = "button";
    remove.setAttribute("aria-label", `Supprimer la série du ${date.textContent}`);
    remove.textContent = "×";
    remove.addEventListener("click", () => {
      if (!window.confirm(`Supprimer la série « ${series.targetName} » enregistrée le ${date.textContent} ?`)) return;
      const updatedSeries = state.savedSeries.filter((item) => item.id !== series.id);
      const updatedMatches = state.savedMatches.filter((match) =>
        match.status === "active" || updatedSeries.some((item) => item.matchId === match.id));
      if (persistSavedData(updatedSeries, updatedMatches)) {
        state.savedSeries = updatedSeries;
        state.savedMatches = updatedMatches;
        renderSavedSeries();
        renderSavedMatches();
      }
    });

    row.append(details, scores, remove);
    elements.savedList.appendChild(row);
  });
}

function renderSavedMatches() {
  const activeMatch = activeSavedMatch();
  const target = activeTarget();
  elements.startMatch.textContent = activeMatch ? "Nouveau match" : "Démarrer un match";
  elements.startMatch.disabled = state.cropMode || state.analysisBusy;
  elements.addSeriesToMatch.disabled = !activeMatch
    || !hasScoredShots(target)
    || isSeriesStillSaved(target.matchSeriesId)
    || (activeMatch && hasMatchCartonRange(activeMatch) && nextMatchCartonNumber(activeMatch) === null)
    || state.cropMode
    || state.analysisBusy;

  if (!activeMatch) {
    elements.matchSummary.textContent = "Aucun match en cours. Les séries enregistrées seules restent indépendantes.";
    elements.matchSummary.classList.remove("is-over-limit");
  } else {
    const totals = matchTotals(activeMatch);
    const perCarton = normalizeShotsPerCarton(
      activeMatch.shotsPerCarton,
      activeMatch.discipline || DEFAULT_DISCIPLINE
    );
    const countLabel = `${totals.shotCount}/${MATCH_SHOT_LIMIT} plombs${perCarton ? ` (${perCarton} par carton)` : ""}`;
    const totalLabel = `${totals.integerTotal} pts (${formatDecimal(totals.decimalTotal)})`;
    const nextCartonNumber = nextMatchCartonNumber(activeMatch);
    const cartonRangeLabel = hasMatchCartonRange(activeMatch)
      ? ` · cartons N° ${activeMatch.cartonNumberStart}–${activeMatch.cartonNumberEnd}${nextCartonNumber === null ? " · plage épuisée" : ` · prochain N° ${nextCartonNumber}`}`
      : "";
    if (totals.shotCount > MATCH_SHOT_LIMIT) {
      elements.matchSummary.textContent = `Match en cours · ${countLabel} · ${totalLabel} · dépassement de ${totals.shotCount - MATCH_SHOT_LIMIT} plomb(s)${cartonRangeLabel}.`;
      elements.matchSummary.classList.add("is-over-limit");
    } else {
      const completionLabel = totals.shotCount === MATCH_SHOT_LIMIT ? " · objectif atteint" : "";
      elements.matchSummary.textContent = `Match en cours · ${countLabel} · ${totalLabel} · ${totals.seriesCount} carton(s)${completionLabel}${cartonRangeLabel}.`;
      elements.matchSummary.classList.remove("is-over-limit");
    }
  }

  elements.savedMatchCount.textContent = String(state.savedMatches.length);
  elements.savedMatchList.replaceChildren();
  if (state.savedMatches.length === 0) {
    const empty = document.createElement("li");
    empty.className = "saved-list-empty";
    empty.textContent = "Aucun match enregistré.";
    elements.savedMatchList.appendChild(empty);
    return;
  }

  state.savedMatches.forEach((match) => {
    const totals = matchTotals(match);
    const row = document.createElement("li");
    row.className = "match-entry";
    const details = document.createElement("div");
    details.className = "match-entry-details";
    const date = document.createElement("span");
    date.className = "match-entry-date";
    date.textContent = new Date(match.date).toLocaleString("fr-FR", {
      dateStyle: "short",
      timeStyle: "short"
    });
    const status = document.createElement("span");
    status.className = "match-entry-status";
    status.textContent = match.status === "active" ? "En cours" : "Terminé";
    details.append(date, status);
    if (hasMatchCartonRange(match)) {
      const range = document.createElement("span");
      range.className = "match-entry-range";
      range.textContent = `Cartons N° ${match.cartonNumberStart}–${match.cartonNumberEnd}`;
      details.appendChild(range);
    }

    const scores = document.createElement("span");
    scores.className = "match-entry-scores";
    const integer = document.createElement("strong");
    integer.textContent = `${totals.integerTotal} pts · ${totals.shotCount}/${MATCH_SHOT_LIMIT}`;
    const decimal = document.createElement("span");
    decimal.textContent = formatDecimal(totals.decimalTotal);
    scores.append(integer, decimal);
    row.append(details, scores);
    elements.savedMatchList.appendChild(row);
  });
}

function createSavedSeries(target, matchId, cartonNumberOverride) {
  const shots = scoresFor(target);
  const cartonNumber = typeof cartonNumberOverride === "string"
    ? cartonNumberOverride
    : typeof target.cartonNumber === "string"
      ? target.cartonNumber.trim()
      : "";
  return {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    date: new Date().toISOString(),
    targetName: target.name,
    discipline: target.discipline || DEFAULT_DISCIPLINE,
    ...(cartonNumber ? { cartonNumber } : {}),
    integerTotal: shots.reduce((total, shot) => total + shot.integer, 0),
    decimalTotal: Math.round(shots.reduce((total, shot) => total + shot.decimal, 0) * 10) / 10,
    shots,
    ...(matchId ? { matchId } : {})
  };
}

async function startNewMatch() {
  const activeMatch = activeSavedMatch();
  if (activeMatch) {
    const totals = matchTotals(activeMatch);
    if (totals.shotCount > 0 && totals.shotCount < MATCH_SHOT_LIMIT
      && !window.confirm(`Le match actuel compte ${totals.shotCount} plomb(s). Le terminer et en démarrer un nouveau ?`)) {
      return;
    }
  }

  const cartonRange = await requestMatchCartonRange();
  if (!cartonRange) return;

  let matches = state.savedMatches;
  if (activeMatch) {
    matches = state.savedMatches.filter((match) => match.id !== activeMatch.id);
    if (matchTotals(activeMatch).shotCount > 0) {
      matches = [{ ...activeMatch, status: "completed" }, ...matches];
    }
  }
  const nextMatch = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    date: new Date().toISOString(),
    status: "active",
    discipline: cartonRange.discipline,
    shotsPerCarton: cartonRange.shotsPerCarton,
    ...(cartonRange.manual ? {} : {
      cartonNumberStart: cartonRange.first,
      cartonNumberEnd: cartonRange.last,
      nextCartonNumber: cartonRange.first
    })
  };
  const updatedMatches = [nextMatch, ...matches];
  if (!persistSavedData(state.savedSeries, updatedMatches)) return;
  state.savedMatches = updatedMatches;
  setDefaultShotsPerCarton(cartonRange.shotsPerCarton, cartonRange.discipline);
  const target = activeTarget();
  if (target && !isSeriesStillSaved(target.savedSeriesId)
    && (target.discipline || DEFAULT_DISCIPLINE) === cartonRange.discipline) {
    target.expectedShots = cartonRange.shotsPerCarton;
  }
  render();
  const rangeLabel = hasMatchCartonRange(nextMatch)
    ? ` · cartons ${nextMatch.cartonNumberStart} à ${nextMatch.cartonNumberEnd}`
    : "";
  showToast(`Nouveau match de 60 plombs (${cartonRange.shotsPerCarton} par carton) démarré${rangeLabel}.`);
}

function saveCurrentSeries() {
  const target = activeTarget();
  if (!hasScoredShots(target) || isSeriesStillSaved(target.savedSeriesId)) return;
  if (!confirmShotCount(target)) return;

  const series = createSavedSeries(target, null);
  const updatedSeries = [series, ...state.savedSeries];
  if (!persistSavedData(updatedSeries, state.savedMatches)) return;
  state.savedSeries = updatedSeries;
  target.savedSeriesId = series.id;
  render();
  showToast(goToNextPendingTarget()
    ? "Série enregistrée · carton suivant affiché."
    : "Série enregistrée sur cet appareil.");
}

function addSeriesToActiveMatch() {
  const target = activeTarget();
  const match = activeSavedMatch();
  if (!hasScoredShots(target) || !match) return;
  if ((target.discipline || DEFAULT_DISCIPLINE) !== (match.discipline || DEFAULT_DISCIPLINE)) {
    showToast("Ce carton et le match n’utilisent pas la même discipline.");
    return;
  }
  if (isSeriesStillSaved(target.matchSeriesId)) {
    showToast("Ce carton a déjà été ajouté au match.");
    return;
  }

  const cartonNumber = nextMatchCartonNumber(match);
  if (cartonNumber === null) {
    showToast(`La plage de cartons N° ${match.cartonNumberStart} à ${match.cartonNumberEnd} est épuisée.`);
    return;
  }
  if (!confirmShotCount(target)) return;
  const series = createSavedSeries(target, match.id, cartonNumber);
  const updatedSeries = [series, ...state.savedSeries];
  const updatedMatches = cartonNumber === undefined
    ? state.savedMatches
    : state.savedMatches.map((item) => item.id === match.id
      ? { ...item, nextCartonNumber: incrementMatchCartonNumber(match, cartonNumber) }
      : item);
  if (!persistSavedData(updatedSeries, updatedMatches)) return;
  if (cartonNumber !== undefined) target.cartonNumber = cartonNumber;
  target.matchSeriesId = series.id;
  state.savedSeries = updatedSeries;
  state.savedMatches = updatedMatches;
  render();
  const totals = matchTotals(match);
  const cartonLabel = cartonNumber === undefined ? "" : ` · carton N° ${cartonNumber}`;
  const movedToNext = goToNextPendingTarget();
  showToast(`Série ajoutée au match${cartonLabel} : ${totals.shotCount}/${MATCH_SHOT_LIMIT} plombs.${movedToNext ? " Carton suivant affiché." : ""}`);
}

function exportSavedSeries() {
  if (state.savedSeries.length === 0) return;

  const exportedAt = new Date();
  const exportData = {
    format: "carton.saved-series",
    version: 2,
    exportedAt: exportedAt.toISOString(),
    series: state.savedSeries,
    matches: state.savedMatches
  };
  if (!downloadExportFile(
    JSON.stringify(exportData, null, 2),
    `carton-historique-${exportedAt.toISOString().slice(0, 10)}.json`,
    "application/json"
  )) return;

  showToast(`${state.savedSeries.length} série(s) exportée(s) en JSON.`);
}

function escapeCsvField(value) {
  return `"${String(value).replace(/"/g, '""')}"`;
}

function exportSavedSeriesCsv() {
  if (state.savedSeries.length === 0) return;

  const maxShotCount = state.savedSeries.reduce(
    (maximum, series) => Math.max(maximum, series.shots.length),
    0
  );
  const header = ["Date", "Match", "N° carton", "Nom du carton", "Total entier", "Total décimal", "Nombre de tirs"];
  for (let shotIndex = 0; shotIndex < maxShotCount; shotIndex += 1) {
    const shotNumber = shotIndex + 1;
    header.push(`Tir ${shotNumber} entier`, `Tir ${shotNumber} décimal`, `Tir ${shotNumber} à vérifier`);
  }

  const rows = [header];
  state.savedSeries.forEach((series) => {
    const match = state.savedMatches.find((item) => item.id === series.matchId);
    const row = [
      new Date(series.date).toLocaleString("fr-FR"),
      match ? new Date(match.date).toLocaleDateString("fr-FR") : "Entraînement",
      series.cartonNumber || "",
      series.targetName,
      series.integerTotal,
      formatDecimal(series.decimalTotal),
      series.shots.length
    ];
    series.shots.forEach((shot) => {
      row.push(
        shot.integer,
        formatDecimal(shot.decimal),
        shot.uncertaintyReasons && shot.uncertaintyReasons.length > 0 ? "Oui" : "Non"
      );
    });
    while (row.length < header.length) row.push("");
    rows.push(row);
  });

  const csv = `\uFEFF${rows.map((row) => row.map(escapeCsvField).join(";")).join("\r\n")}`;
  const exportedAt = new Date();
  const filename = `carton-historique-${exportedAt.toISOString().slice(0, 10)}.csv`;
  if (!downloadExportFile(csv, filename, "text/csv;charset=utf-8")) return;

  showToast(`${state.savedSeries.length} série(s) exportée(s) en CSV.`);
}

function downloadExportFile(contents, filename, mimeType) {
  let downloadUrl = null;
  const link = document.createElement("a");

  try {
    const blob = new Blob([contents], { type: mimeType });
    downloadUrl = URL.createObjectURL(blob);
    link.href = downloadUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
  } catch (error) {
    showToast(`Impossible d’exporter l’historique : ${error.message}`);
    return false;
  } finally {
    link.remove();
    if (downloadUrl) window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
  }

  return true;
}

function stopCameraStream(stream) {
  stream.getTracks().forEach((track) => track.stop());
}

function stopCamera() {
  if (state.cameraStream) {
    stopCameraStream(state.cameraStream);
    state.cameraStream = null;
  }
  elements.cameraVideo.srcObject = null;
  elements.cameraVideo.hidden = true;
  elements.cameraPlaceholder.hidden = false;
  elements.capturePhoto.disabled = true;
}

function cameraErrorMessage(error) {
  if (error.name === "NotAllowedError" || error.name === "PermissionDeniedError") {
    return "Accès refusé. Autorisez la caméra dans les paramètres du navigateur, puis réessayez.";
  }
  if (error.name === "NotFoundError" || error.name === "DevicesNotFoundError") {
    return "Aucune caméra n’a été détectée sur cet appareil.";
  }
  if (error.name === "NotReadableError" || error.name === "TrackStartError") {
    return "La caméra est indisponible. Fermez les autres applications qui pourraient l’utiliser.";
  }
  if (error.name === "SecurityError") {
    return "Le navigateur bloque la caméra sur cette adresse. Ouvrez l’application en HTTPS ou sur localhost.";
  }
  return `Impossible d’ouvrir la caméra${error.message ? ` : ${error.message}` : "."}`;
}

// Sur téléphone, l’appareil photo du système donne la pleine résolution (≈ 4000 px)
// et la mise au point ; la vidéo du navigateur plafonne souvent à 640 × 480.
function prefersSystemCamera() {
  return Boolean(window.matchMedia && window.matchMedia("(pointer: coarse)").matches);
}

async function openCamera() {
  if (prefersSystemCamera()) {
    elements.cameraPicker.click();
    return;
  }
  if (elements.cameraDialog.open) return;
  elements.cameraDialog.showModal();
  elements.cameraStatus.textContent = "Demande d’accès à la caméra…";
  elements.cameraFallback.hidden = false;

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    elements.cameraStatus.textContent = "La caméra n’est pas accessible sur cette adresse. Ouvrez l’application en HTTPS ou sur localhost, ou choisissez un fichier.";
    return;
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" }, width: { ideal: 4096 }, height: { ideal: 3072 } },
      audio: false
    });
    if (!elements.cameraDialog.open) {
      stopCameraStream(stream);
      return;
    }

    state.cameraStream = stream;
    elements.cameraVideo.srcObject = stream;
    await elements.cameraVideo.play();
    if (!elements.cameraDialog.open) return;
    elements.cameraVideo.hidden = false;
    elements.cameraPlaceholder.hidden = true;
    elements.cameraStatus.textContent = "Caméra prête. Posez le carton à plat sur un fond noir, cadrez-le de face puis capturez la photo.";
    elements.capturePhoto.disabled = false;
  } catch (error) {
    stopCamera();
    elements.cameraStatus.textContent = cameraErrorMessage(error);
  }
}

async function captureCameraFrame() {
  const video = elements.cameraVideo;
  if (!video.videoWidth || !video.videoHeight) {
    throw new Error("Aucune image caméra n’est disponible pour la capture.");
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  // Photo pleine résolution du capteur quand le navigateur le permet.
  const track = state.cameraStream && state.cameraStream.getVideoTracks()[0];
  if (track && typeof window.ImageCapture === "function") {
    try {
      const still = await new window.ImageCapture(track).takePhoto();
      if (still && still.size) return new File([still], `carton-${timestamp}.jpg`, { type: still.type || "image/jpeg" });
    } catch {
      // Sinon, on garde l’image de la vidéo.
    }
  }

  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("Impossible de préparer l’image de la caméra.");
  }
  context.drawImage(video, 0, 0, canvas.width, canvas.height);

  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
  if (!blob) {
    throw new Error("Le navigateur n’a pas pu créer la photo.");
  }
  if (Math.min(canvas.width, canvas.height) < CAMERA_MIN_SIDE_PX) {
    showToast(`Photo en basse résolution (${canvas.width} × ${canvas.height}) : pour plus de précision, prenez la photo avec l’appareil photo puis « + Ajouter ».`);
  }
  return new File([blob], `carton-${timestamp}.jpg`, { type: "image/jpeg" });
}

function setMode(mode) {
  const target = activeTarget();
  if (!target || state.cropMode) return;
  if (mode === "radius" && !target.center) {
    showToast("Indiquez d’abord le centre du carton.");
    mode = "center";
  }
  if (mode === "shots" && (!target.center || !target.outerRadiusPx)) {
    showToast("Calibrez d’abord le centre et le cercle 1.");
    mode = target.center ? "radius" : "center";
  }
  state.mode = mode;
  render();
}

function svgElement(name, attributes) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", name);
  Object.entries(attributes).forEach(([key, value]) => element.setAttribute(key, String(value)));
  return element;
}

function appendCrosshair(parent, point, unitsPerPixel, armLength, gap, className) {
  const crosshair = svgElement("g", { class: className });
  const horizontalArm = armLength * unitsPerPixel.x;
  const verticalArm = armLength * unitsPerPixel.y;
  const horizontalGap = gap * unitsPerPixel.x;
  const verticalGap = gap * unitsPerPixel.y;
  const lines = [
    { x1: point.x - horizontalArm, y1: point.y, x2: point.x - horizontalGap, y2: point.y },
    { x1: point.x + horizontalGap, y1: point.y, x2: point.x + horizontalArm, y2: point.y },
    { x1: point.x, y1: point.y - verticalArm, x2: point.x, y2: point.y - verticalGap },
    { x1: point.x, y1: point.y + verticalGap, x2: point.x, y2: point.y + verticalArm }
  ];
  lines.forEach((line) => crosshair.appendChild(svgElement("line", {
    ...line,
    class: "overlay-crosshair-line"
  })));
  parent.appendChild(crosshair);
}

function renderCursor(target) {
  const previous = elements.overlay.querySelector(".overlay-cursor");
  if (previous) previous.remove();
  if (!state.cursorPoint) return;

  const rect = elements.overlay.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const unitsPerPixel = {
    x: target.width / rect.width,
    y: target.height / rect.height
  };
  const isShotMode = state.mode === "shots" && target.outerRadiusPx;
  const cursor = svgElement("g", {
    class: `overlay-cursor ${isShotMode ? "overlay-cursor-shot" : "overlay-cursor-crosshair"}`
  });

  if (isShotMode) {
    const pelletRadius = pelletRadiusPx(target);
    cursor.appendChild(svgElement("circle", {
      cx: state.cursorPoint.x,
      cy: state.cursorPoint.y,
      r: pelletRadius,
      class: "overlay-shot-circle overlay-shot-cursor"
    }));
    appendCrosshair(cursor, state.cursorPoint, unitsPerPixel, 10, 5, "overlay-cursor-arms");
  } else {
    appendCrosshair(cursor, state.cursorPoint, unitsPerPixel, 22, 3, "overlay-cursor-arms");
    cursor.appendChild(svgElement("circle", {
      cx: state.cursorPoint.x,
      cy: state.cursorPoint.y,
      r: 2.5 * unitsPerPixel.x,
      class: "overlay-crosshair-center"
    }));
  }
  if (state.touchPlacement) {
    const fingerPoint = state.touchPlacement.fingerPoint;
    cursor.appendChild(svgElement("line", {
      x1: fingerPoint.x,
      y1: fingerPoint.y,
      x2: state.cursorPoint.x,
      y2: state.cursorPoint.y,
      class: "overlay-touch-guide"
    }));
  }
  elements.overlay.appendChild(cursor);
}

function renderOverlay(target) {
  const overlay = elements.overlay;
  const overlayWidth = overlay.getBoundingClientRect().width;
  const labelFontSize = overlayWidth ? Math.max(8, (target.width / overlayWidth) * 5.5) : 8;
  overlay.replaceChildren();
  overlay.setAttribute("viewBox", `0 0 ${target.width} ${target.height}`);
  overlay.setAttribute("preserveAspectRatio", "none");
  overlay.classList.remove("mode-center", "mode-radius", "mode-shot");
  overlay.classList.add(`mode-${state.mode}`);
  overlay.removeAttribute("hidden");

  const fromMm = target.center && target.outerRadiusPx && target.projection
    ? invertHomography(target.projection.toMm)
    : null;
  if (fromMm) {
    // Anneau 1 tel qu’il apparaît sur la photo (perspective comprise).
    const radiusMm = disciplineOf(target).outerRingRadiusMm;
    const points = [];
    for (let step = 0; step < 180; step += 1) {
      const angle = (step / 180) * 2 * Math.PI;
      const point = applyHomography(fromMm, radiusMm * Math.cos(angle), radiusMm * Math.sin(angle));
      points.push(`${point.x.toFixed(1)},${point.y.toFixed(1)}`);
    }
    overlay.appendChild(svgElement("polygon", { points: points.join(" "), class: "overlay-calibration" }));
  } else if (target.center && target.outerRadiusPx) {
    overlay.appendChild(svgElement("ellipse", {
      cx: target.center.x,
      cy: target.center.y,
      rx: target.outerRadiusPx,
      ry: target.outerRadiusPx * radiusScaleYOf(target),
      class: "overlay-calibration"
    }));
  }

  const group = target.center && target.outerRadiusPx ? impactGroup(target) : null;
  elements.groupCenterHelp.hidden = !group;
  if (group) {
    overlay.appendChild(svgElement("circle", {
      cx: group.center.x,
      cy: group.center.y,
      r: group.radius,
      class: "overlay-impact-group"
    }));
    overlay.appendChild(svgElement("line", {
      x1: target.center.x,
      y1: target.center.y,
      x2: group.center.x,
      y2: group.center.y,
      class: "overlay-group-offset"
    }));
  }

  target.shots.forEach((point, index) => {
    const score = scoreShot(target, point);
    const isUncertain = Boolean(score && score.uncertaintyReasons.length);
    overlay.appendChild(svgElement("circle", {
      cx: point.x,
      cy: point.y,
      r: pelletRadiusPx(target),
      class: isUncertain
        ? "overlay-shot-circle overlay-shot-uncertain"
        : "overlay-shot-circle"
    }));
    if (target.width > 330) {
      const label = svgElement("text", {
        x: point.x,
        y: point.y,
        class: isUncertain
          ? "overlay-shot-index overlay-shot-index-uncertain"
          : "overlay-shot-index"
      });
      label.textContent = `${index + 1}${isUncertain ? "?" : score && score.manual ? "✎" : ""}`;
      label.style.fontSize = `${labelFontSize}px`;
      overlay.appendChild(label);
    }
  });

  if (target.center) {
    const rect = overlay.getBoundingClientRect();
    const unitsPerPixel = {
      x: rect.width ? target.width / rect.width : 1,
      y: rect.height ? target.height / rect.height : 1
    };
    appendCrosshair(overlay, target.center, unitsPerPixel, 18, 3, "overlay-center-crosshair");
    overlay.appendChild(svgElement("circle", {
      cx: target.center.x,
      cy: target.center.y,
      r: 2.5 * unitsPerPixel.x,
      class: "overlay-crosshair-center"
    }));
    if (group) {
      appendCrosshair(overlay, group.center, unitsPerPixel, 15, 3, "overlay-virtual-center");
      overlay.appendChild(svgElement("circle", {
        cx: group.center.x,
        cy: group.center.y,
        r: 2.5 * unitsPerPixel.x,
        class: "overlay-virtual-center-dot"
      }));
      const label = svgElement("text", {
        x: group.center.x + (group.radius + 5 * unitsPerPixel.x) * Math.SQRT1_2,
        y: group.center.y - (group.radius + 5 * unitsPerPixel.y) * Math.SQRT1_2,
        "text-anchor": "middle",
        "dominant-baseline": "central",
        class: "overlay-virtual-center-label"
      });
      label.textContent = "CV";
      label.style.fontSize = `${labelFontSize}px`;
      overlay.appendChild(label);
    }
  }
  if (state.cropMode && state.cropSelection) {
    overlay.appendChild(svgElement("rect", {
      x: state.cropSelection.x,
      y: state.cropSelection.y,
      width: state.cropSelection.width,
      height: state.cropSelection.height,
      class: "overlay-crop-selection"
    }));
  }
  renderCursor(target);
}

// Compteur posé sur l’image : le nombre d’impacts trouvés reste visible sans faire défiler.
function renderShotCountBadge(target, found, uncertainCount) {
  const badge = elements.shotCountBadge;
  if (!target) {
    badge.hidden = true;
    return;
  }
  const expected = expectedShotsFor(target);
  badge.hidden = false;
  badge.classList.toggle("is-complete", found === expected);
  badge.classList.toggle("is-missing", found < expected);
  badge.classList.toggle("is-extra", found > expected);
  const status = found === expected
    ? "le compte est bon"
    : found < expected ? `${expected - found} manquant${expected - found > 1 ? "s" : ""}` : `${found - expected} de trop`;
  const count = document.createElement("strong");
  count.textContent = `${found}/${expected}`;
  const label = document.createElement("span");
  label.textContent = ` impacts · ${status}${uncertainCount ? ` · ${uncertainCount} à vérifier` : ""}`;
  badge.replaceChildren(count, label);
}

function renderShotList(target) {
  const scores = target ? scoresFor(target) : [];
  elements.shotList.replaceChildren();

  if (!target || scores.length === 0) {
    const empty = document.createElement("li");
    empty.className = "shot-list-empty";
    empty.textContent = "Les scores apparaîtront ici.";
    elements.shotList.appendChild(empty);
    elements.seriesCount.textContent = target ? `0/${expectedShotsFor(target)} tirs` : "0 tirs";
    elements.seriesCount.classList.remove("is-mismatch", "is-missing", "is-complete");
    renderShotCountBadge(target, 0, 0);
    elements.integerTotal.textContent = "—";
    elements.decimalTotal.textContent = "—";
    elements.shotListHint.textContent = "—";
    return;
  }

  const integerTotal = scores.reduce((sum, score) => sum + score.integer, 0);
  const decimalTotal = scores.reduce((sum, score) => sum + score.decimal, 0);
  const unit = target.analysisNote
    ? (scores.length === 1 ? "repère" : "repères")
    : (scores.length === 1 ? "tir" : "tirs");
  const expected = expectedShotsFor(target);
  const countMismatch = scores.length !== expected;
  elements.seriesCount.textContent = `${scores.length}/${expected} ${unit}`;
  elements.seriesCount.classList.toggle("is-mismatch", scores.length > expected);
  elements.seriesCount.classList.toggle("is-missing", scores.length < expected);
  elements.seriesCount.classList.toggle("is-complete", scores.length === expected);
  elements.integerTotal.textContent = String(integerTotal);
  elements.decimalTotal.textContent = formatDecimal(Math.round(decimalTotal * 10) / 10);
  const uncertainCount = scores.filter((score) => score.uncertaintyReasons.length > 0).length;
  const manualCount = scores.filter((score) => score.manual).length;
  const countWarning = scores.length > expected
    ? ` · ${scores.length - expected} de trop`
    : countMismatch ? ` · ${expected - scores.length} manquant(s)` : "";
  elements.shotListHint.textContent = `${scores.length} ${unit}${countWarning}${uncertainCount ? ` · ${uncertainCount} à vérifier` : ""}${manualCount ? ` · ${manualCount} saisi(s) à la main` : ""}`;
  elements.shotListHint.classList.toggle("shot-list-hint-mismatch", scores.length > expected);
  renderShotCountBadge(target, scores.length, uncertainCount);

  scores.forEach((score, index) => {
    const row = document.createElement("li");
    row.className = "shot-row";
    if (score.uncertaintyReasons.length) row.classList.add("shot-row-uncertain");
    const number = document.createElement("span");
    number.className = "shot-number";
    number.textContent = String(index + 1);
    if (score.uncertaintyReasons.length) {
      const warning = document.createElement("span");
      warning.className = "shot-warning";
      warning.textContent = "?";
      warning.title = score.uncertaintyReasons.join(" ");
      warning.setAttribute("role", "img");
      warning.setAttribute("aria-label", `À vérifier : ${score.uncertaintyReasons.join(" ")}`);
      row.append(number, warning);
    } else {
      row.appendChild(number);
    }
    const integer = document.createElement("span");
    integer.className = "shot-score-integer";
    integer.textContent = `${score.integer} pts`;
    const point = target.shots[index];
    const decimal = document.createElement("button");
    decimal.type = "button";
    decimal.className = score.manual ? "shot-score-decimal shot-score-manual" : "shot-score-decimal";
    decimal.textContent = score.manual ? `${formatDecimal(score.decimal)} ✎` : formatDecimal(score.decimal);
    decimal.title = score.manual
      ? `Score saisi à la main (calcul : ${formatDecimal(score.computedDecimal)}). Cliquer pour le modifier.`
      : "Cliquer pour saisir le score à la main.";
    decimal.setAttribute("aria-label", score.manual
      ? `Impact ${index + 1} : ${formatDecimal(score.decimal)} saisi à la main, calcul ${formatDecimal(score.computedDecimal)}. Modifier`
      : `Impact ${index + 1} : ${formatDecimal(score.decimal)}. Saisir le score à la main`);
    decimal.addEventListener("click", () => editShotScore(target, point, row, decimal, index));
    const remove = document.createElement("button");
    remove.className = "shot-remove";
    remove.type = "button";
    remove.setAttribute("aria-label", `Retirer l’impact ${index + 1}`);
    remove.title = `Retirer l’impact ${index + 1}`;
    remove.textContent = "×";
    remove.addEventListener("click", () => {
      target.shots.splice(index, 1);
      markTargetChanged(target);
      if (target.analysisNote) {
        target.analysisNote = "Repères modifiés manuellement. Vérifiez le nombre total de tirs avant d’enregistrer.";
      }
      render();
    });
    row.append(integer, decimal, remove);
    elements.shotList.appendChild(row);
  });
}

// Remplace le score d’un impact par une saisie manuelle (« 9,4 ») ; vide = calcul automatique.
function editShotScore(target, point, row, button, index) {
  const score = scoreShot(target, point);
  const input = document.createElement("input");
  input.type = "text";
  input.inputMode = "decimal";
  input.className = "shot-score-input";
  input.value = score ? formatDecimal(score.decimal) : "";
  input.placeholder = "ex. 9,4";
  input.setAttribute("aria-label", `Score de l’impact ${index + 1} (vide pour revenir au calcul)`);
  let finished = false;
  const finish = (commit) => {
    if (finished) return;
    if (commit) {
      const value = parseManualScore(input.value);
      if (value === undefined) {
        showToast("Score invalide : saisir 0 ou un score de 1,0 à 10,9 (par exemple 9,4).");
        input.focus();
        input.select();
        return;
      }
      finished = true;
      const computed = scoreShot(target, { ...point, manualDecimal: undefined });
      const previous = Number.isFinite(point.manualDecimal) ? point.manualDecimal : null;
      // Saisir le score calculé revient à retirer la saisie manuelle.
      const next = value === null || (computed && value === computed.decimal) ? null : value;
      if (next === null) delete point.manualDecimal;
      else point.manualDecimal = next;
      if (next !== previous) markTargetChanged(target);
    } else {
      finished = true;
    }
    render();
  };
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      finish(true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      finish(false);
    }
  });
  input.addEventListener("blur", () => finish(true));
  button.replaceWith(input);
  row.classList.add("shot-row-editing");
  input.focus();
  input.select();
}

function renderCalibration(target) {
  if (!target) {
    elements.stepNumber.textContent = "1";
    elements.stepTitle.textContent = "Importez un carton pour commencer";
    elements.stepCopy.textContent = "Vous pourrez ensuite indiquer le centre et le bord du cercle 1.";
    return;
  }

  if (state.cropMode) {
    elements.stepNumber.textContent = "✂";
    elements.stepTitle.textContent = "Ajustez le recadrage";
    elements.stepCopy.textContent = state.cropAutoDetected
      ? "Le cadre bleu indique la zone proposée. Glissez sur l’image pour la remplacer."
      : "Glissez sur l’image pour tracer un cadre bleu autour de la zone à garder.";
    return;
  }

  if (!target.center) {
    elements.stepNumber.textContent = "1";
    elements.stepTitle.textContent = "Pointez le centre du carton";
    elements.stepCopy.textContent = isCoarsePointer()
      ? "La croix apparaît au-dessus du doigt. Maintenez et glissez pour la placer au centre, puis relâchez."
      : "Visez le centre de la cible, puis cliquez sur « Cercle 1 ».";
  } else if (!target.outerRadiusPx) {
    elements.stepNumber.textContent = "2";
    elements.stepTitle.textContent = "Calibrez la taille du carton";
    elements.stepCopy.textContent = isCoarsePointer()
      ? "La croix apparaît au-dessus du doigt. Maintenez et glissez pour la placer sur le bord du cercle 1, puis relâchez."
      : "Cliquez sur le bord du cercle 1, ou sur le bord noir du cercle 7 : il sera converti en cercle 1.";
  } else {
    elements.stepNumber.textContent = "3";
    elements.stepTitle.textContent = state.mode === "center"
      ? "Repositionnez le centre si nécessaire"
      : state.mode === "radius"
        ? "Cliquez sur le bord du cercle 1"
        : target.analysisNote
          ? "Vérifiez les impacts repérés"
          : "Cliquez au centre de chaque impact";
    elements.stepCopy.textContent = state.mode === "shots"
      ? target.analysisNote
        ? isCoarsePointer()
          ? "Maintenez et glissez pour placer le cercle orange au centre du trou, puis relâchez. Supprimez les repères imprécis."
          : "Supprimez les repères imprécis et cliquez sur les impacts manquants ; le cercle orange représente un trou de 4,5 mm."
        : isCoarsePointer()
          ? "Le cercle orange apparaît au-dessus du doigt. Maintenez et glissez pour le placer au centre du trou, puis relâchez."
          : "Le cercle orange représente le trou de 4,5 mm ; s’il touche une ligne, le score supérieur s’applique."
      : isCoarsePointer()
        ? "La croix apparaît au-dessus du doigt. Maintenez et glissez pour viser le bord du cercle 1, puis relâchez."
        : "La croix agrandie facilite le centrage ; cliquez sur le bord du cercle 1.";
  }
}

function isCoarsePointer() {
  return window.matchMedia("(pointer: coarse)").matches;
}

function resizeStage(target) {
  if (!target) return;
  const shellWidth = elements.stageShell.clientWidth;
  if (!shellWidth) return;
  const maxHeight = Math.min(window.innerHeight * 0.7, 760);
  const width = Math.min(shellWidth, maxHeight * (target.width / target.height));
  elements.stage.style.width = `${width}px`;
  elements.stage.style.aspectRatio = `${target.width} / ${target.height}`;
  elements.stage.style.minHeight = "0";
  elements.stage.style.maxHeight = `${maxHeight}px`;
}

function render() {
  const target = activeTarget();
  // Un carton est ouvert : l’en-tête se fait discret pour laisser la place au carton.
  document.body.classList.toggle("has-target", Boolean(target));
  renderDisciplineChoice();
  const isExperimentalTarget = target && target.discipline === "carabine-10m";
  elements.disciplineWarning.hidden = !isExperimentalTarget;
  elements.disciplineWarning.textContent = isExperimentalTarget
    ? "Carabine 10 m : calcul expérimental non validé. Vérifiez manuellement chaque impact et chaque score."
    : "";
  elements.targetSelect.replaceChildren();
  state.targets.forEach((item, index) => {
    const option = document.createElement("option");
    option.value = String(item.id);
    option.textContent = `${isTargetDone(item) ? "✓ " : ""}${index + 1}. ${targetDisplayName(item)}`;
    option.selected = item.id === state.activeId;
    elements.targetSelect.appendChild(option);
  });
  if (state.targets.length === 0) {
    const option = document.createElement("option");
    option.textContent = "Aucun carton";
    option.selected = true;
    elements.targetSelect.appendChild(option);
  }
  elements.targetSelect.disabled = state.targets.length === 0 || state.cropMode || state.analysisBusy;

  const hasTarget = Boolean(target);
  elements.cartonNumber.value = target && target.cartonNumber ? target.cartonNumber : "";
  elements.cartonNumber.disabled = !target || state.cropMode || state.analysisBusy;
  const disciplineId = target && target.discipline || state.selectedDiscipline;
  elements.cartonDiscipline.value = disciplineId;
  elements.cartonDiscipline.disabled = !target || state.cropMode || state.analysisBusy;
  populateShotsPerCartonSelect(elements.shotsPerCarton, disciplineId, expectedShotsFor(target));
  elements.shotsPerCarton.disabled = state.cropMode || state.analysisBusy;
  elements.analysisNote.hidden = !target || !target.analysisNote;
  elements.analysisNote.textContent = target && target.analysisNote ? target.analysisNote : "";
  elements.emptyState.hidden = hasTarget;
  elements.image.hidden = !hasTarget;
  if (hasTarget) {
    elements.overlay.removeAttribute("hidden");
  } else {
    elements.overlay.setAttribute("hidden", "");
  }
  elements.stage.classList.toggle("empty", !hasTarget);
  elements.imageName.textContent = target ? targetDisplayName(target) : "Aucune image sélectionnée";
  elements.imageDimensions.textContent = target ? `${target.width} × ${target.height} px` : "";

  if (target) {
    if (elements.image.dataset.targetId !== String(target.id)) {
      elements.image.src = target.url;
      elements.image.dataset.targetId = String(target.id);
    }
    resizeStage(target);
    renderImageZoom(target);
    renderOverlay(target);
  } else {
    elements.image.removeAttribute("src");
    delete elements.image.dataset.targetId;
    elements.groupCenterHelp.hidden = true;
    elements.stage.style.width = "";
    elements.stage.style.aspectRatio = "";
    elements.stage.style.minHeight = "";
    elements.stage.style.maxHeight = "";
    renderImageZoom(null);
  }

  elements.centerButton.disabled = !hasTarget || state.cropMode || state.analysisBusy;
  elements.radiusButton.disabled = !hasTarget || !target.center || state.cropMode || state.analysisBusy;
  elements.shotsButton.disabled = !hasTarget || !target.center || !target.outerRadiusPx || state.cropMode || state.analysisBusy;
  elements.analyzeButton.disabled = !hasTarget || state.cropMode || state.analysisBusy;
  elements.analyzeButton.textContent = state.analysisBusy ? "Analyse…" : "Analyser";
  elements.cropButton.disabled = !hasTarget || state.cropMode || state.analysisBusy;
  elements.cropButton.classList.toggle("is-active", state.cropMode);
  elements.cropControls.hidden = !state.cropMode;
  elements.cropApply.disabled = !state.cropMode || !state.cropSelection
    || state.cropSelection.width < 40 || state.cropSelection.height < 40;
  elements.addImages.disabled = state.cropMode || state.analysisBusy;
  elements.takePhoto.disabled = state.cropMode || state.analysisBusy;
  renderFolderWatch();
  elements.undoButton.disabled = !target || target.shots.length === 0 || state.cropMode || state.analysisBusy;
  elements.clearButton.disabled = !target || target.shots.length === 0 || state.cropMode || state.analysisBusy;
  elements.saveSeries.disabled = !hasScoredShots(target)
    || isSeriesStillSaved(target.savedSeriesId)
    || state.cropMode
    || state.analysisBusy;
  elements.saveSeries.textContent = target && hasScoredShots(target) && isSeriesStillSaved(target.savedSeriesId)
    ? "Série enregistrée ✓"
    : "Enregistrer la série";
  elements.centerButton.classList.toggle("is-active", state.mode === "center" && hasTarget);
  elements.radiusButton.classList.toggle("is-active", state.mode === "radius" && hasTarget);
  elements.shotsButton.classList.toggle("is-active", state.mode === "shots" && hasTarget);
  renderCalibration(target);
  renderShotList(target);
  renderSavedSeries();
  renderSavedMatches();
}

function renderImageZoom(target) {
  const zoom = target && Number.isFinite(target.zoom) ? target.zoom : MIN_IMAGE_ZOOM;
  let transform = "";
  if (target && zoom !== MIN_IMAGE_ZOOM) {
    // Le zoom vise le centre de la cible (pas le milieu de l’image), sans sortir de l’image.
    const maxShift = (zoom - 1) / 2;
    const shiftOf = (value, size) => {
      if (!Number.isFinite(value) || !size) return 0;
      return Math.max(-maxShift, Math.min(maxShift, -zoom * (value / size - 0.5)));
    };
    const shiftX = target.center ? shiftOf(target.center.x, target.width) : 0;
    const shiftY = target.center ? shiftOf(target.center.y, target.height) : 0;
    transform = `translate(${(shiftX * 100).toFixed(3)}%, ${(shiftY * 100).toFixed(3)}%) scale(${zoom})`;
  }
  elements.image.style.transform = transform;
  elements.overlay.style.transform = transform;
  elements.zoomControls.hidden = !target;
  // Affichage seulement : l’analyse lit toujours l’image d’origine.
  elements.image.classList.toggle("is-negative", state.negativeView);
  elements.negativeToggle.setAttribute("aria-pressed", String(state.negativeView));
  elements.negativeToggle.disabled = !target;
  elements.zoomReset.textContent = `${Math.round(zoom * 100)} %`;
  elements.zoomOut.disabled = !target || zoom <= MIN_IMAGE_ZOOM;
  elements.zoomIn.disabled = !target || zoom >= MAX_IMAGE_ZOOM;
  elements.zoomReset.disabled = !target || zoom === MIN_IMAGE_ZOOM;
}

function changeImageZoom(amount) {
  const target = activeTarget();
  if (!target) return;
  const currentZoom = Number.isFinite(target.zoom) ? target.zoom : MIN_IMAGE_ZOOM;
  target.zoom = Math.max(MIN_IMAGE_ZOOM, Math.min(MAX_IMAGE_ZOOM, currentZoom + amount));
  render();
}

function getOverlayPoint(event, target, verticalOffsetPx = 0) {
  const rect = elements.overlay.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(target.width, ((event.clientX - rect.left) / rect.width) * target.width)),
    y: Math.max(0, Math.min(target.height, ((event.clientY - verticalOffsetPx - rect.top) / rect.height) * target.height))
  };
}

function commitOverlayPoint(target, point, mode) {
  state.cursorPoint = point;
  markTargetChanged(target);

  if (mode === "center") {
    target.center = point;
    target.outerRadiusPx = null;
    target.radiusScaleY = 1;
    target.projection = null;
    target.analysisNote = null;
    state.mode = "radius";
  } else if (mode === "radius") {
    let radius = Math.hypot(point.x - target.center.x, point.y - target.center.y);
    if (radius < target.width * 0.02) {
      showToast("Le point choisi est trop près du centre. Visez le bord extérieur du cercle 1.");
      return;
    }
    if (elements.image.complete && elements.image.naturalWidth) {
      try {
        const geometry = detectTargetGeometry(target, elements.image);
        if (geometry) {
          // Le clic est ramené à l'échelle horizontale si le scan est étiré verticalement.
          target.radiusScaleY = geometry.radiusScaleY || 1;
          target.projection = null;
          radius = targetDistancePx(target, point);
        }
        if (geometry && Math.abs(radius - geometry.blackRadiusPx) <= geometry.blackRadiusPx * 0.22) {
          radius = geometry.outerRadiusPx;
          showToast(`Bord du cercle ${disciplineOf(target).blackOuterRing} reconnu : calibrage converti au cercle 1.`);
        } else if (!geometry) {
          showToast("Disque noir non détecté ; le point est interprété comme le cercle 1.");
        }
      } catch (error) {
        showToast(`Détection du cercle 7 impossible : ${error.message}. Le point est interprété comme le cercle 1.`);
      }
    }
    target.outerRadiusPx = radius;
    target.analysisNote = null;
    state.mode = "shots";
  } else {
    target.shots.push(point);
    if (target.analysisNote) {
      target.analysisNote = "Repères modifiés manuellement. Vérifiez le nombre total de tirs avant d’enregistrer.";
    }
  }
  render();
}

function updateCropSelection(point) {
  const target = activeTarget();
  if (!target || !state.cropDragStart) return;
  const x = Math.min(state.cropDragStart.x, point.x);
  const y = Math.min(state.cropDragStart.y, point.y);
  const width = Math.abs(point.x - state.cropDragStart.x);
  const height = Math.abs(point.y - state.cropDragStart.y);
  if (width < target.width * 0.03 || height < target.height * 0.03) return;
  state.cropSelection = { x, y, width, height };
  state.cropAutoDetected = false;
  const touchesFrame = x <= 1 || y <= 1 || x + width >= target.width - 1 || y + height >= target.height - 1;
  elements.cropHelp.textContent = touchesFrame
    ? "La sélection touche le bord de la photo ; une partie du carton peut manquer."
    : "Zone manuelle sélectionnée. Faites glisser pour la redessiner si nécessaire.";
}

async function startCropMode() {
  const target = activeTarget();
  if (!target) return;

  state.cropMode = true;
  state.cropDragStart = null;
  state.cropPreviousSelection = null;
  state.cropAutoDetected = false;
  state.cursorPoint = null;
  state.cropSelection = {
    x: target.width * 0.05,
    y: target.height * 0.05,
    width: target.width * 0.9,
    height: target.height * 0.9
  };
  elements.cropHelp.textContent = "Recherche automatique de la zone des anneaux…";
  render();

  try {
    const selection = await detectTargetCrop(target);
    if (!state.cropMode || activeTarget() !== target) return;
    if (selection) {
      state.cropSelection = selection;
      state.cropAutoDetected = true;
      const touchesFrame = selection.x <= 1 || selection.y <= 1
        || selection.x + selection.width >= target.width - 1
        || selection.y + selection.height >= target.height - 1;
      elements.cropHelp.textContent = touchesFrame
        ? "La zone touche le bord de la photo ; une partie du carton peut manquer. Faites glisser pour ajuster."
        : "Proposition automatique prête. Faites glisser sur l’image pour redessiner la zone.";
    } else {
      elements.cropHelp.textContent = "Zone non détectée automatiquement. Dessinez-la en glissant sur l’image.";
      showToast("Zone cible non détectée. Vous pouvez tracer le recadrage manuellement.");
    }
  } catch (error) {
    if (!state.cropMode || activeTarget() !== target) return;
    elements.cropHelp.textContent = "Détection impossible. Dessinez la zone en glissant sur l’image.";
    showToast(`Détection automatique impossible : ${error.message}`);
  }
  render();
}

function cancelCropMode() {
  state.cropMode = false;
  state.cropSelection = null;
  state.cropDragStart = null;
  state.cropPreviousSelection = null;
  state.cropAutoDetected = false;
  render();
}

async function applyCrop() {
  const target = activeTarget();
  const selection = state.cropSelection;
  if (!target || !selection) return;

  const x = Math.max(0, Math.round(selection.x));
  const y = Math.max(0, Math.round(selection.y));
  const width = Math.min(target.width - x, Math.round(selection.width));
  const height = Math.min(target.height - y, Math.round(selection.height));
  if (width < 40 || height < 40) {
    showToast("La zone sélectionnée est trop petite pour créer un carton.");
    return;
  }

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Impossible de préparer le recadrage.");
  const image = new Image();
  image.src = target.url;
  await image.decode();
  context.drawImage(image, x, y, width, height, 0, 0, width, height);

  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.94));
  if (!blob) throw new Error("Le navigateur n’a pas pu créer l’image recadrée.");
  const name = target.name.replace(/\.[^.]+$/, "");
  const cartonNumber = target.cartonNumber || "";
  const expectedShots = expectedShotsFor(target);
  const file = new File([blob], `${name}-recadre.jpg`, { type: "image/jpeg" });
  cancelCropMode();
  await addFiles([file]);
  const croppedTarget = activeTarget();
  if (croppedTarget) {
    croppedTarget.cartonNumber = cartonNumber;
    croppedTarget.expectedShots = expectedShots;
    croppedTarget.discipline = target.discipline;
    render();
  }
}

elements.overlay.addEventListener("pointerdown", (event) => {
  const target = activeTarget();
  if (!target || state.analysisBusy) return;
  if (state.cropMode) {
    state.cropDragStart = getOverlayPoint(event, target);
    state.cropPreviousSelection = state.cropSelection;
    elements.overlay.setPointerCapture(event.pointerId);
    return;
  }
  if (event.pointerType === "touch") {
    state.touchPlacement = {
      pointerId: event.pointerId,
      mode: state.mode,
      fingerPoint: getOverlayPoint(event, target)
    };
    state.cursorPoint = getOverlayPoint(event, target, TOUCH_POINTER_OFFSET_PX);
    elements.overlay.setPointerCapture(event.pointerId);
    renderCursor(target);
    return;
  }
  commitOverlayPoint(target, getOverlayPoint(event, target), state.mode);
});

elements.overlay.addEventListener("pointermove", (event) => {
  const target = activeTarget();
  if (!target) return;
  if (state.touchPlacement && event.pointerId === state.touchPlacement.pointerId) {
    state.touchPlacement.fingerPoint = getOverlayPoint(event, target);
    state.cursorPoint = getOverlayPoint(event, target, TOUCH_POINTER_OFFSET_PX);
    renderCursor(target);
    return;
  }
  if (state.cropMode && state.cropDragStart) {
    updateCropSelection(getOverlayPoint(event, target));
    renderOverlay(target);
    return;
  }
  state.cursorPoint = getOverlayPoint(event, target);
  renderCursor(target);
});

elements.overlay.addEventListener("pointerup", (event) => {
  if (state.touchPlacement && event.pointerId === state.touchPlacement.pointerId) {
    const target = activeTarget();
    const placement = state.touchPlacement;
    state.touchPlacement = null;
    if (target) {
      commitOverlayPoint(target, getOverlayPoint(event, target, TOUCH_POINTER_OFFSET_PX), placement.mode);
    }
    return;
  }
  if (!state.cropMode || !state.cropDragStart) return;
  const target = activeTarget();
  const point = target ? getOverlayPoint(event, target) : null;
  const width = point ? Math.abs(point.x - state.cropDragStart.x) : 0;
  const height = point ? Math.abs(point.y - state.cropDragStart.y) : 0;
  if (!target || width < Math.max(40, target.width * 0.03) || height < Math.max(40, target.height * 0.03)) {
    state.cropSelection = state.cropPreviousSelection;
    showToast("La zone tracée est trop petite. Dessinez un rectangle plus grand.");
  } else {
    updateCropSelection(point);
  }
  state.cropDragStart = null;
  state.cropPreviousSelection = null;
  if (target) renderOverlay(target);
  render();
});

elements.overlay.addEventListener("pointercancel", (event) => {
  if (state.touchPlacement && event.pointerId === state.touchPlacement.pointerId) {
    state.touchPlacement = null;
    state.cursorPoint = null;
    const cursor = elements.overlay.querySelector(".overlay-cursor");
    if (cursor) cursor.remove();
    return;
  }
  if (!state.cropMode) return;
  state.cropSelection = state.cropPreviousSelection;
  state.cropDragStart = null;
  state.cropPreviousSelection = null;
  render();
});

elements.overlay.addEventListener("pointerleave", () => {
  if (state.cropMode || state.touchPlacement) return;
  state.cursorPoint = null;
  const cursor = elements.overlay.querySelector(".overlay-cursor");
  if (cursor) cursor.remove();
});

elements.imagePicker.addEventListener("change", async (event) => {
  const files = Array.from(event.target.files || []);
  event.target.value = "";
  await addFiles(files);
});

elements.cameraPicker.addEventListener("change", async (event) => {
  const files = Array.from(event.target.files || []);
  event.target.value = "";
  await addFiles(files);
});

function isPdfFile(file) {
  return file.type === "application/pdf" || /\.pdf$/i.test(file.name || "");
}

// Ajoute des images et des PDF ; renvoie les cartons créés.
async function addFiles(files, { activate = true } = {}) {
  const pdfFiles = files.filter(isPdfFile);
  const imageFiles = files.filter((file) => !isPdfFile(file) && file.type.startsWith("image/"));
  if (imageFiles.length + pdfFiles.length !== files.length) {
    showToast("Certains fichiers n’ont pas été ajoutés : seuls les images (JPG, PNG) et les PDF sont acceptés.");
  }

  const added = imageFiles.length ? await addImageFiles(imageFiles, { activate }) : [];
  for (const pdfFile of pdfFiles) {
    try {
      const pdfTargets = await importPdfFile(pdfFile);
      if (activate && added.length === 0 && pdfTargets.length) {
        selectTarget(pdfTargets[0]);
        render();
      }
      added.push(...pdfTargets);
    } catch (error) {
      showToast(`Import du PDF « ${pdfFile.name} » impossible : ${error.message}`);
    }
  }
  return added;
}

// ---- Import PDF : chaque page portant une cible devient un carton ----

const PDFJS_BASE_URL = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/";
const PDFJS_INTEGRITY = "sha384-/1qUCSGwTur9vjf/z9lmu/eCUYbpOTgSjmpbMQZ1/CtX2v/WcAIKqRv+U1DUCG6e";
const PDF_RENDER_DPI = 200;
const PDF_MAX_PAGE_SIDE_PX = 4000;
let pdfJsLoading = null;

// La bibliothèque PDF n’est chargée qu’au premier import d’un PDF ; le PDF reste sur l’appareil.
function loadPdfJs() {
  if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  if (!pdfJsLoading) {
    pdfJsLoading = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = `${PDFJS_BASE_URL}pdf.min.js`;
      script.integrity = PDFJS_INTEGRITY;
      script.crossOrigin = "anonymous";
      script.onload = () => {
        if (!window.pdfjsLib) {
          reject(new Error("la bibliothèque PDF n’a pas pu démarrer."));
          return;
        }
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = `${PDFJS_BASE_URL}pdf.worker.min.js`;
        resolve(window.pdfjsLib);
      };
      script.onerror = () => {
        pdfJsLoading = null;
        reject(new Error("la lecture des PDF nécessite une connexion Internet lors du premier import."));
      };
      document.head.appendChild(script);
    });
  }
  return pdfJsLoading;
}

async function renderPdfPage(page) {
  const baseViewport = page.getViewport({ scale: 1 });
  const scale = Math.min(
    PDF_RENDER_DPI / 72,
    PDF_MAX_PAGE_SIDE_PX / Math.max(baseViewport.width, baseViewport.height)
  );
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("impossible de préparer l’image de la page.");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: context, viewport }).promise;
  return canvas;
}

async function importPdfFile(pdfFile) {
  const disciplineId = state.selectedDiscipline;
  const pdfjs = await loadPdfJs();
  const pdf = await pdfjs.getDocument({ data: await pdfFile.arrayBuffer() }).promise;
  const baseName = (pdfFile.name || "Scan").replace(/\.pdf$/i, "");
  const targets = [];
  let skippedPages = 0;
  try {
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      showToast(`PDF « ${baseName} » : page ${pageNumber}/${pdf.numPages}…`);
      const page = await pdf.getPage(pageNumber);
      const canvas = await renderPdfPage(page);
      page.cleanup();
      // Verso, page blanche… : sans disque noir, ce n’est pas une cible.
      if (!detectTargetGeometry({ width: canvas.width, height: canvas.height, discipline: disciplineId }, canvas)) {
        skippedPages += 1;
        continue;
      }
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
      if (!blob) throw new Error(`la page ${pageNumber} n’a pas pu être convertie.`);
      const pageLabel = String(pageNumber).padStart(String(pdf.numPages).length, "0");
      const file = new File([blob], `${baseName} - p${pageLabel}.jpg`, { type: "image/jpeg" });
      const [target] = await addImageFiles([file], { activate: false, disciplineId });
      if (!target) continue;
      target.fromPdf = true;
      try {
        await runTargetAnalysis(target);
      } catch (error) {
        target.analysisNote = `Analyse automatique impossible : ${error.message} Calibrez ce carton manuellement.`;
      }
      targets.push(target);
    }
  } finally {
    pdf.destroy();
  }
  render();
  const skippedLabel = skippedPages
    ? ` · ${skippedPages} page(s) sans cible ignorée(s) (verso ou page blanche)`
    : "";
  showToast(targets.length
    ? `PDF « ${baseName} » : ${targets.length} carton(s) importé(s) et analysé(s)${skippedLabel}.`
    : `Aucune cible trouvée dans le PDF « ${baseName} »${skippedLabel}.`);
  return targets;
}

async function addImageFiles(imageFiles, { activate = true, disciplineId = state.selectedDiscipline } = {}) {
  const loaded = await Promise.all(imageFiles.map((file) => new Promise((resolve) => {
    const id = state.nextId++;
    const name = file.name || `Photo ${id}`;
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => resolve({
      id,
      name,
      url,
      width: image.naturalWidth,
      height: image.naturalHeight,
      cartonNumber: "",
      center: null,
      outerRadiusPx: null,
      shots: [],
      analysisNote: null,
      zoom: MIN_IMAGE_ZOOM,
      expectedShots: defaultShotsPerCartonFor(disciplineId),
      discipline: disciplineId
    });
    image.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    image.src = url;
  })));

  const validTargets = loaded.filter(Boolean);
  state.targets.push(...validTargets);
  if (validTargets.length) {
    if (activate) {
      state.activeId = validTargets[0].id;
      state.mode = "center";
      state.cursorPoint = null;
    }
    render();
  }
  if (validTargets.length !== imageFiles.length) {
    showToast("Au moins une image n’a pas pu être ouverte. Essayez un fichier JPG ou PNG.");
  }
  return validTargets;
}

// ---- Surveillance d’un dossier de scans (Chrome / Edge sur ordinateur) ----

const WATCH_INTERVAL_MS = 2000;
const CAMERA_MIN_SIDE_PX = 1500; // en dessous, les trous ne font que quelques pixels
const WATCH_MAX_FAILED_READS = 3; // dossier illisible 3 fois de suite : arrêt
const WATCH_MAX_FILE_ATTEMPTS = 3; // un scan illisible est réessayé 3 fois
const WATCH_ACTIVE_KEY = "carton.watch-active.v1";
const WATCH_SEEN_KEY = "carton.watch-seen.v1";
const WATCH_DB_NAME = "carton-tir";
const WATCH_DB_STORE = "folders";
const WATCHED_IMAGE_PATTERN = /\.(jpe?g|png|webp|pdf)$/i;

function supportsFolderWatch() {
  return typeof window.showDirectoryPicker === "function";
}

function isTargetDone(target) {
  return Boolean(target)
    && (isSeriesStillSaved(target.matchSeriesId) || isSeriesStillSaved(target.savedSeriesId));
}

function selectTarget(target) {
  state.activeId = target.id;
  state.cursorPoint = null;
  state.mode = !target.center ? "center" : !target.outerRadiusPx ? "radius" : "shots";
}

// Après validation d’un carton, passe au suivant qui reste à vérifier.
function goToNextPendingTarget() {
  const current = activeTarget();
  const startIndex = current ? state.targets.indexOf(current) : -1;
  const ordered = [...state.targets.slice(startIndex + 1), ...state.targets.slice(0, Math.max(0, startIndex))];
  const next = ordered.find((target) => !isTargetDone(target));
  if (!next) return false;
  selectTarget(next);
  render();
  return true;
}

async function listFolderImages(handle) {
  const items = [];
  for await (const [name, entry] of handle.entries()) {
    if (entry.kind !== "file" || !WATCHED_IMAGE_PATTERN.test(name)) continue;
    try {
      items.push({ name, file: await entry.getFile() });
    } catch {
      // Fichier en cours d’écriture, renommé ou verrouillé : on le reverra au passage suivant.
    }
  }
  return items.sort((a, b) => a.file.lastModified - b.file.lastModified || a.name.localeCompare(b.name));
}

function rememberFolderWatch(name) {
  try {
    if (name) window.localStorage.setItem(WATCH_ACTIVE_KEY, name);
    else window.localStorage.removeItem(WATCH_ACTIVE_KEY);
  } catch {
    // Stockage indisponible : seul l’avertissement après rechargement est perdu.
  }
  if (!name) {
    try {
      window.localStorage.removeItem(WATCH_SEEN_KEY);
    } catch {
      // Sans conséquence.
    }
    storeWatchHandle(null);
  }
}

// Noms des scans déjà traités : à la reprise, seuls les autres sont importés.
function saveWatchSeen(watch) {
  try {
    window.localStorage.setItem(WATCH_SEEN_KEY, JSON.stringify([...watch.seen]));
  } catch {
    // Stockage indisponible : la reprise automatique proposera alors tout le dossier.
  }
}

function loadWatchSeen() {
  try {
    const names = JSON.parse(window.localStorage.getItem(WATCH_SEEN_KEY) || "null");
    return Array.isArray(names) ? names : null;
  } catch {
    return null;
  }
}

// Le dossier choisi est gardé dans IndexedDB (le seul stockage qui accepte un accès à un dossier).
function openWatchDatabase() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) {
      reject(new Error("IndexedDB indisponible"));
      return;
    }
    const request = window.indexedDB.open(WATCH_DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(WATCH_DB_STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function storeWatchHandle(handle) {
  try {
    const db = await openWatchDatabase();
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(WATCH_DB_STORE, "readwrite");
      const store = transaction.objectStore(WATCH_DB_STORE);
      if (handle) store.put(handle, "folder");
      else store.delete("folder");
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
    });
    db.close();
  } catch {
    // Sans mémoire du dossier, il faudra seulement le rechoisir après un rechargement.
  }
}

async function loadWatchHandle() {
  try {
    const db = await openWatchDatabase();
    const handle = await new Promise((resolve, reject) => {
      const request = db.transaction(WATCH_DB_STORE, "readonly").objectStore(WATCH_DB_STORE).get("folder");
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
    db.close();
    return handle;
  } catch {
    return null;
  }
}

function watchWasActive() {
  try {
    return window.localStorage.getItem(WATCH_ACTIVE_KEY);
  } catch {
    return null;
  }
}

// Après un rechargement : reprend la surveillance seule si le navigateur a gardé l’autorisation,
// sinon propose « Reprendre la surveillance » (un clic suffit pour redonner l’accès).
async function restoreFolderWatch() {
  const name = watchWasActive();
  if (!name || !supportsFolderWatch()) return;
  const handle = await loadWatchHandle();
  if (handle && typeof handle.queryPermission === "function") {
    let permission = "prompt";
    try {
      permission = await handle.queryPermission({ mode: "read" });
    } catch {
      permission = "prompt";
    }
    if (permission === "granted") {
      const resumed = await beginFolderWatch(handle, loadWatchSeen());
      if (resumed) return;
    } else if (permission === "prompt") {
      state.watchResumeHandle = handle;
      state.watchWarning = `La page a été rechargée ou rouverte : la surveillance du dossier « ${handle.name} » est en pause. Cliquez sur « Reprendre la surveillance » (choisissez « Autoriser à chaque visite » pour qu’elle reprenne seule la prochaine fois).`;
      render();
      return;
    }
  }
  state.watchWarning = `La page a été rechargée ou rouverte : la surveillance du dossier « ${name} » est arrêtée et les nouveaux scans ne sont plus importés. Cliquez sur « Surveiller un dossier » pour la relancer.`;
  render();
}

async function resumeFolderWatch() {
  const handle = state.watchResumeHandle;
  if (!handle) return startFolderWatch();
  let permission = "denied";
  try {
    permission = await handle.requestPermission({ mode: "read" });
  } catch (error) {
    showToast(`Accès au dossier refusé : ${error.message}`);
  }
  if (permission !== "granted") {
    state.watchResumeHandle = null;
    state.watchWarning = `L’accès au dossier « ${handle.name} » n’a pas été autorisé : cliquez sur « Surveiller un dossier » pour le choisir de nouveau.`;
    render();
    return;
  }
  await beginFolderWatch(handle, loadWatchSeen());
}

async function startFolderWatch() {
  let handle;
  try {
    handle = await window.showDirectoryPicker({ id: "carton-scans", mode: "read" });
  } catch (error) {
    if (error.name !== "AbortError") showToast(`Impossible d’ouvrir le dossier : ${error.message}`);
    return;
  }
  await beginFolderWatch(handle, null);
}

// seenNames : scans déjà traités lors d’une surveillance précédente (reprise), sinon null.
async function beginFolderWatch(handle, seenNames) {
  const watch = { handle, seen: new Set(seenNames || []), pending: new Map(), attempts: new Map(), failedReads: 0, timer: null, busy: false, received: 0 };
  let waitingCount = 0;
  try {
    const existing = await listFolderImages(handle);
    if (seenNames) {
      waitingCount = existing.filter((item) => !watch.seen.has(item.name)).length;
    } else if (existing.length && !window.confirm(
      `Le dossier « ${handle.name} » contient déjà ${existing.length} image(s).\n\nOK : les importer aussi.\nAnnuler : n’importer que les prochains scans.`
    )) {
      existing.forEach((item) => watch.seen.add(item.name));
    }
  } catch (error) {
    showToast(`Lecture du dossier impossible : ${error.message}`);
    return false;
  }

  stopFolderWatch(false);
  state.watch = watch;
  state.watchWarning = null;
  state.watchResumeHandle = null;
  rememberFolderWatch(handle.name);
  storeWatchHandle(handle);
  saveWatchSeen(watch);
  watch.timer = window.setInterval(pollWatchedFolder, WATCH_INTERVAL_MS);
  render();
  if (seenNames) {
    showToast(`Surveillance du dossier « ${handle.name} » reprise${waitingCount ? ` : ${waitingCount} scan(s) arrivé(s) entre-temps vont être importés` : ""}.`);
  } else {
    showToast(`Dossier « ${handle.name} » surveillé : chaque nouveau scan sera importé et analysé.`);
  }
  pollWatchedFolder();
  return true;
}

function stopFolderWatch(notify = true) {
  if (!state.watch) return;
  window.clearInterval(state.watch.timer);
  const name = state.watch.handle.name;
  state.watch = null;
  if (notify) {
    rememberFolderWatch(null);
    state.watchWarning = null;
  }
  render();
  if (notify) showToast(`Surveillance du dossier « ${name} » arrêtée.`);
}

// Arrêt non demandé : l’avertissement reste affiché jusqu’à la relance.
function failFolderWatch(watch, reason) {
  if (state.watch !== watch) return;
  const name = watch.handle.name;
  stopFolderWatch(false);
  rememberFolderWatch(null);
  state.watchWarning = `La surveillance du dossier « ${name} » s’est arrêtée (${reason}) : les nouveaux scans ne sont plus importés. Cliquez sur « Surveiller un dossier » pour la relancer.`;
  render();
}

async function pollWatchedFolder() {
  const watch = state.watch;
  if (!watch || watch.busy) return;
  watch.busy = true;
  try {
    let items;
    try {
      items = await listFolderImages(watch.handle);
      watch.failedReads = 0;
    } catch (error) {
      // Le dossier lui-même est illisible : on insiste un peu avant d’abandonner.
      watch.failedReads += 1;
      if (watch.failedReads >= WATCH_MAX_FAILED_READS) failFolderWatch(watch, `dossier illisible : ${error.message}`);
      return;
    }
    const ready = [];
    for (const { name, file } of items) {
      if (watch.seen.has(name)) continue;
      // On attend que la taille du fichier soit stable : le scanner a fini d’écrire.
      if (file.size > 0 && watch.pending.get(name) === file.size) {
        watch.seen.add(name);
        watch.pending.delete(name);
        ready.push(file);
      } else {
        watch.pending.set(name, file.size);
      }
    }
    if (ready.length && state.watch === watch) {
      await importScannedFiles(ready, watch);
      saveWatchSeen(watch);
    }
  } catch (error) {
    // Erreur imprévue : on la signale sans arrêter la surveillance.
    showToast(`Scan non importé : ${error.message} Nouvel essai dans quelques secondes.`);
  } finally {
    watch.busy = false;
  }
}

async function importScannedFiles(files, watch) {
  const current = activeTarget();
  // Ne pas interrompre la vérification en cours : on ne bascule que si rien n’est en cours.
  let activate = !current || isTargetDone(current);
  const added = [];
  for (const file of files) {
    try {
      const targets = await addFiles([file], { activate });
      added.push(...targets);
      if (targets.length) activate = false;
      watch.attempts.delete(file.name);
    } catch (error) {
      const attempts = (watch.attempts.get(file.name) || 0) + 1;
      watch.attempts.set(file.name, attempts);
      if (attempts < WATCH_MAX_FILE_ATTEMPTS) {
        watch.seen.delete(file.name); // réessayé au passage suivant
      } else {
        showToast(`Le scan « ${file.name} » n’a pas pu être lu (${error.message}). Ajoutez-le à la main.`);
      }
    }
  }
  if (!added.length) return;
  watch.received += added.length;
  for (const target of added) {
    if (target.fromPdf) continue; // déjà analysé à l’import du PDF
    try {
      await runTargetAnalysis(target);
    } catch (error) {
      target.analysisNote = `Analyse automatique impossible : ${error.message} Calibrez ce carton manuellement.`;
    }
    if (target.id === state.activeId) {
      state.mode = target.outerRadiusPx ? "shots" : "center";
    }
  }
  render();
  const waiting = state.targets.filter((target) => !isTargetDone(target)).length;
  showToast(`${added.length} scan(s) reçu(s) et analysé(s) · ${waiting} carton(s) à vérifier.`);
}

function renderFolderWatch() {
  const supported = supportsFolderWatch();
  elements.watchFolder.hidden = !supported;
  elements.watchFolder.textContent = state.watch
    ? "Arrêter la surveillance"
    : state.watchResumeHandle ? "Reprendre la surveillance" : "Surveiller un dossier";
  elements.watchFolder.classList.toggle("is-active", Boolean(state.watch));
  const warning = !state.watch && supported ? state.watchWarning : null;
  elements.watchStatus.hidden = !state.watch && !warning;
  elements.watchStatus.classList.toggle("watch-status-warning", Boolean(warning));
  if (state.watch) {
    const waiting = state.targets.filter((target) => !isTargetDone(target)).length;
    elements.watchStatus.textContent = `Dossier « ${state.watch.handle.name} » surveillé · ${state.watch.received} scan(s) reçu(s) · ${waiting} carton(s) à vérifier. Enregistrer ou ajouter au match passe au carton suivant.`;
  } else if (warning) {
    elements.watchStatus.textContent = `⚠ ${warning}`;
  }
}

function requestMatchCartonRange() {
  elements.numberRangeCopy.textContent = "Indiquez les numéros du premier et du dernier carton du match. Le dernier numéro est proposé automatiquement d’après le nombre de plombs par carton. La numérotation peut varier selon le club.";
  elements.numberRangeFirst.value = "";
  elements.numberRangeLast.value = "";
  elements.numberRangeError.textContent = "";
  const target = activeTarget();
  const disciplineId = target && target.discipline || state.selectedDiscipline;
  // En pistolet, conserver le choix de match à 2 ; 10 reste le réglage d’entraînement.
  const defaultForMatch = defaultShotsPerCartonFor(disciplineId) === 10
    ? 2
    : defaultShotsPerCartonFor(disciplineId);
  populateShotsPerCartonSelect(elements.matchShotsPerCarton, disciplineId, defaultForMatch, true);
  let lastEditedByHand = false;

  const selectedShotsPerCarton = () =>
    normalizeShotsPerCarton(elements.matchShotsPerCarton.value, disciplineId)
      || DISCIPLINES[disciplineId].defaultShotsPerCarton;
  const suggestLastNumber = () => {
    if (lastEditedByHand) return;
    const firstText = elements.numberRangeFirst.value.trim();
    if (!/^\d+$/.test(firstText)) {
      elements.numberRangeLast.value = "";
      return;
    }
    const cartonCount = Math.ceil(MATCH_SHOT_LIMIT / selectedShotsPerCarton());
    elements.numberRangeLast.value = String(Number(firstText) + cartonCount - 1)
      .padStart(firstText.length, "0");
  };
  const handleLastInput = () => {
    lastEditedByHand = elements.numberRangeLast.value.trim() !== "";
    if (!lastEditedByHand) suggestLastNumber();
  };

  return new Promise((resolve) => {
    let selectedRange = null;
    const handleClose = () => {
      elements.numberRangeForm.removeEventListener("submit", handleSubmit);
      elements.skipNumberRange.removeEventListener("click", handleSkip);
      elements.numberRangeFirst.removeEventListener("input", suggestLastNumber);
      elements.matchShotsPerCarton.removeEventListener("change", suggestLastNumber);
      elements.numberRangeLast.removeEventListener("input", handleLastInput);
      if (elements.numberRangeDialog.returnValue === "assign") {
        resolve({ ...selectedRange, discipline: disciplineId });
      } else if (elements.numberRangeDialog.returnValue === "manual") {
        resolve({
          manual: true,
          shotsPerCarton: selectedShotsPerCarton(),
          discipline: disciplineId
        });
      } else {
        resolve(null);
      }
    };
    const handleSubmit = (event) => {
      event.preventDefault();
      const firstText = elements.numberRangeFirst.value.trim();
      const lastText = elements.numberRangeLast.value.trim();
      if (!/^\d+$/.test(firstText) || !/^\d+$/.test(lastText)) {
        elements.numberRangeError.textContent = "Saisissez les deux numéros en chiffres, ou choisissez la saisie manuelle.";
        return;
      }

      const first = Number(firstText);
      const last = Number(lastText);
      if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || last < first) {
        elements.numberRangeError.textContent = "Le numéro du dernier carton doit être supérieur ou égal au premier.";
        return;
      }
      selectedRange = { first: firstText, last: lastText, shotsPerCarton: selectedShotsPerCarton() };
      elements.numberRangeDialog.close("assign");
    };
    const handleSkip = () => elements.numberRangeDialog.close("manual");

    elements.numberRangeDialog.returnValue = "";
    elements.numberRangeForm.addEventListener("submit", handleSubmit);
    elements.skipNumberRange.addEventListener("click", handleSkip);
    elements.numberRangeFirst.addEventListener("input", suggestLastNumber);
    elements.matchShotsPerCarton.addEventListener("change", suggestLastNumber);
    elements.numberRangeLast.addEventListener("input", handleLastInput);
    elements.numberRangeDialog.addEventListener("close", handleClose, { once: true });
    elements.numberRangeDialog.showModal();
  });
}

document.getElementById("empty-import").addEventListener("click", () => elements.imagePicker.click());
document.getElementById("empty-camera").addEventListener("click", openCamera);
document.getElementById("add-images").addEventListener("click", () => elements.imagePicker.click());
document.getElementById("take-photo").addEventListener("click", openCamera);
elements.watchFolder.addEventListener("click", () => {
  if (state.watch) stopFolderWatch();
  else if (state.watchResumeHandle) resumeFolderWatch();
  else startFolderWatch();
});
document.getElementById("close-camera").addEventListener("click", () => elements.cameraDialog.close());
elements.cameraDialog.addEventListener("close", stopCamera);
elements.cameraDialog.addEventListener("cancel", stopCamera);
elements.cameraFallback.addEventListener("click", () => {
  elements.cameraDialog.close();
  elements.cameraPicker.click();
});
elements.capturePhoto.addEventListener("click", async () => {
  try {
    const photo = await captureCameraFrame();
    elements.cameraDialog.close();
    await addFiles([photo]);
  } catch (error) {
    elements.cameraStatus.textContent = `La capture a échoué : ${error.message}`;
  }
});

elements.disciplineToggle.addEventListener("click", (event) => {
  const button = event.target.closest("[data-discipline]");
  if (!button || !elements.disciplineToggle.contains(button)) return;
  const disciplineId = button.dataset.discipline;
  const discipline = DISCIPLINES[disciplineId];
  if (!discipline || !discipline.enabled) {
    render();
    return;
  }
  state.selectedDiscipline = disciplineId;
  render();
  showToast(`${discipline.label} sélectionnée pour les prochains cartons. Pour un carton déjà importé, changez sa discipline sous le score.`);
});

elements.targetSelect.addEventListener("change", () => {
  state.activeId = Number(elements.targetSelect.value);
  state.cursorPoint = null;
  const target = activeTarget();
  state.mode = target && !target.center ? "center" : target && !target.outerRadiusPx ? "radius" : "shots";
  render();
});

// Corrige la discipline d’un carton importé avec le mauvais choix : les dimensions
// de la cible changent, donc le calibrage et les impacts sont refaits.
elements.cartonDiscipline.addEventListener("change", async () => {
  const target = activeTarget();
  const disciplineId = elements.cartonDiscipline.value;
  const discipline = DISCIPLINES[disciplineId];
  if (!target || state.analysisBusy || state.cropMode || !discipline || !discipline.enabled
    || disciplineId === (target.discipline || DEFAULT_DISCIPLINE)) {
    render();
    return;
  }
  if ((target.center || target.outerRadiusPx || target.shots.length)
    && !window.confirm(`Passer ce carton en ${discipline.label} ? Le calibrage et les impacts seront refaits par une nouvelle analyse.`)) {
    render();
    return;
  }

  target.discipline = disciplineId;
  target.expectedShots = defaultShotsPerCartonFor(disciplineId);
  target.radiusScaleY = 1;
  target.projection = null;
  target.center = null;
  target.outerRadiusPx = null;
  target.shots = [];
  target.analysisNote = null;
  markTargetChanged(target);
  state.cursorPoint = null;
  state.mode = "center";
  state.analysisBusy = true;
  render();
  try {
    showToast(`${discipline.label} : ${await runTargetAnalysis(target)}`);
    state.mode = "shots";
  } catch (error) {
    target.analysisNote = null;
    showToast(`Carton passé en ${discipline.label}. Analyse impossible : ${error.message}`);
  } finally {
    state.analysisBusy = false;
    render();
  }
});

elements.shotsPerCarton.addEventListener("change", () => {
  const target = activeTarget();
  const disciplineId = target && target.discipline || state.selectedDiscipline;
  const value = normalizeShotsPerCarton(elements.shotsPerCarton.value, disciplineId);
  if (!value) return;
  setDefaultShotsPerCarton(value, disciplineId);
  if (target) target.expectedShots = value;
  render();
});

elements.cartonNumber.addEventListener("input", () => {
  const target = activeTarget();
  if (!target) return;
  target.cartonNumber = elements.cartonNumber.value;
  elements.imageName.textContent = targetDisplayName(target);
  const option = Array.from(elements.targetSelect.options)
    .find((item) => item.value === String(target.id));
  if (option) option.textContent = `${state.targets.indexOf(target) + 1}. ${targetDisplayName(target)}`;
});

elements.negativeToggle.addEventListener("click", () => {
  state.negativeView = !state.negativeView;
  try {
    window.localStorage.setItem(NEGATIVE_VIEW_KEY, state.negativeView ? "1" : "0");
  } catch {
    // Préférence non mémorisée (stockage indisponible) : sans conséquence.
  }
  renderImageZoom(activeTarget());
});

elements.zoomOut.addEventListener("click", () => changeImageZoom(-IMAGE_ZOOM_STEP));
elements.zoomIn.addEventListener("click", () => changeImageZoom(IMAGE_ZOOM_STEP));
elements.zoomReset.addEventListener("click", () => {
  const target = activeTarget();
  if (!target) return;
  target.zoom = MIN_IMAGE_ZOOM;
  render();
});

elements.cropButton.addEventListener("click", () => {
  startCropMode().catch((error) => showToast(`Détection automatique impossible : ${error.message}`));
});
elements.analyzeButton.addEventListener("click", analyzeTarget);
elements.cropCancel.addEventListener("click", cancelCropMode);
elements.cropApply.addEventListener("click", () => {
  applyCrop().catch((error) => showToast(`Le recadrage a échoué : ${error.message}`));
});
elements.centerButton.addEventListener("click", () => setMode("center"));
elements.radiusButton.addEventListener("click", () => setMode("radius"));
elements.shotsButton.addEventListener("click", () => setMode("shots"));
elements.undoButton.addEventListener("click", () => {
  const target = activeTarget();
  if (target) {
    target.shots.pop();
    markTargetChanged(target);
    if (target.analysisNote) {
      target.analysisNote = "Repères modifiés manuellement. Vérifiez le nombre total de tirs avant d’enregistrer.";
    }
    render();
  }
});
elements.clearButton.addEventListener("click", () => {
  const target = activeTarget();
  if (target && window.confirm("Effacer tous les impacts de ce carton ?")) {
    target.shots = [];
    target.analysisNote = null;
    markTargetChanged(target);
    render();
  }
});
elements.saveSeries.addEventListener("click", saveCurrentSeries);
elements.startMatch.addEventListener("click", startNewMatch);
elements.addSeriesToMatch.addEventListener("click", addSeriesToActiveMatch);
elements.exportSavedSeries.addEventListener("click", exportSavedSeries);
elements.exportSavedSeriesCsv.addEventListener("click", exportSavedSeriesCsv);

window.addEventListener("resize", () => {
  const target = activeTarget();
  if (target) resizeStage(target);
});

const savedData = loadSavedData();
state.savedSeries = savedData.series;
state.savedMatches = savedData.matches;
render();
restoreFolderWatch();
if (state.savedSeriesLoadError) showToast(state.savedSeriesLoadError);

if ("serviceWorker" in navigator && window.isSecureContext && location.protocol !== "file:") {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch((error) => {
      console.error("Impossible d’activer le mode hors ligne :", error);
    });
  });
}
