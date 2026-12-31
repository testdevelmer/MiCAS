export type CallDirection = 'OUTBOUND' | 'INBOUND' | 'INTERNAL' | 'PRIVATE_TRUNK' | 'TRANSIT' | 'UNKNOWN';
export type DestinationType =
  | 'LOCAL'
  | 'NDD'
  | 'MOBILE'
  | 'IDD'
  | 'TOLL_FREE'
  | 'SPECIAL_SERVICE'
  | 'INTERNAL'
  | 'PRIVATE_TRUNK'
  | 'TRANSIT'
  | 'INVALID'
  | 'UNKNOWN';
export type CallOutcome =
  | 'ANSWERED'
  | 'UNANSWERED'
  | 'BUSY'
  | 'FAILED'
  | 'TOLL_DENIED'
  | 'DND'
  | 'UNKNOWN';
export type BillingStatus = 'RATED' | 'FREE' | 'UNRATED' | 'EXCLUDED' | 'REVIEW_REQUIRED';

export interface AreaCodeRule {
  countryCode: string;
  areaCode: string;
  areaName: string;
  region?: string;
  subscriberLength: number;
  status: string;
}

export interface DialingClassificationInput {
  homeAreaCode: string;
  trunkAccessCode?: string;
  digitInputMode: 'user' | 'smdr';
  dialedNumber: string;
  areaCodes: AreaCodeRule[];
}

export interface NumberClassificationResult {
  destinationType: DestinationType;
  normalizedDigits: string;
  matchedAreaCode: string | null;
  matchedAreaName: string | null;
  reason: string;
}

export interface FullCallClassification {
  // Present only for a confirmed private-to-provider route. The SMDR may omit the station.
  originatingExtension?: string | null;
  direction: CallDirection;
  destinationType: DestinationType;
  outcome: CallOutcome;
  normalizedDigits: string;
  matchedAreaCode: string | null;
  reason: string;
}

export const DEFAULT_PH_AREA_CODES: AreaCodeRule[] = [
  // Area 2: National Capital Region & Greater Metro Manila
  { countryCode: '63', areaCode: '02', areaName: 'Metro Manila / NCR, Rizal, Bacoor, San Pedro', region: 'NCR / Greater Metro Manila', subscriberLength: 8, status: 'active' },

  // Area 3: Western & Central Visayas
  { countryCode: '63', areaCode: '032', areaName: 'Cebu (Cebu City, Mandaue, Lapu-Lapu)', region: 'Central Visayas', subscriberLength: 7, status: 'active' },
  { countryCode: '63', areaCode: '033', areaName: 'Iloilo & Guimaras', region: 'Western Visayas', subscriberLength: 7, status: 'active' },
  { countryCode: '63', areaCode: '034', areaName: 'Negros Occidental (Bacolod)', region: 'Western Visayas', subscriberLength: 7, status: 'active' },
  { countryCode: '63', areaCode: '035', areaName: 'Negros Oriental (Dumaguete) & Siquijor', region: 'Central Visayas', subscriberLength: 7, status: 'active' },
  { countryCode: '63', areaCode: '036', areaName: 'Aklan, Antique & Capiz', region: 'Western Visayas', subscriberLength: 7, status: 'active' },
  { countryCode: '63', areaCode: '038', areaName: 'Bohol (Tagbilaran)', region: 'Central Visayas', subscriberLength: 7, status: 'active' },

  // Area 4: Central Luzon & Southern Tagalog (CALABARZON & MIMAROPA)
  { countryCode: '63', areaCode: '042', areaName: 'Aurora, Marinduque, Quezon & Romblon', region: 'Southern Tagalog / Central Luzon', subscriberLength: 7, status: 'active' },
  { countryCode: '63', areaCode: '043', areaName: 'Batangas, Occidental Mindoro & Oriental Mindoro', region: 'CALABARZON / MIMAROPA', subscriberLength: 7, status: 'active' },
  { countryCode: '63', areaCode: '044', areaName: 'Bulacan & Nueva Ecija', region: 'Central Luzon', subscriberLength: 7, status: 'active' },
  { countryCode: '63', areaCode: '045', areaName: 'Pampanga (Angeles, Clark, San Fernando) & Tarlac', region: 'Central Luzon', subscriberLength: 7, status: 'active' },
  { countryCode: '63', areaCode: '046', areaName: 'Cavite (excl. Bacoor)', region: 'CALABARZON', subscriberLength: 7, status: 'active' },
  { countryCode: '63', areaCode: '047', areaName: 'Bataan & Zambales (Subic, Olongapo)', region: 'Central Luzon', subscriberLength: 7, status: 'active' },
  { countryCode: '63', areaCode: '048', areaName: 'Palawan (Puerto Princesa)', region: 'MIMAROPA', subscriberLength: 7, status: 'active' },
  { countryCode: '63', areaCode: '049', areaName: 'Laguna (excl. San Pedro)', region: 'CALABARZON', subscriberLength: 7, status: 'active' },

  // Area 5: Bicol Region & Eastern Visayas
  { countryCode: '63', areaCode: '052', areaName: 'Albay (Legazpi) & Catanduanes', region: 'Bicol Region', subscriberLength: 7, status: 'active' },
  { countryCode: '63', areaCode: '053', areaName: 'Leyte (Tacloban), Southern Leyte & Biliran', region: 'Eastern Visayas', subscriberLength: 7, status: 'active' },
  { countryCode: '63', areaCode: '054', areaName: 'Camarines Norte & Camarines Sur (Naga)', region: 'Bicol Region', subscriberLength: 7, status: 'active' },
  { countryCode: '63', areaCode: '055', areaName: 'Samar, Northern Samar & Eastern Samar', region: 'Eastern Visayas', subscriberLength: 7, status: 'active' },
  { countryCode: '63', areaCode: '056', areaName: 'Masbate & Sorsogon', region: 'Bicol Region', subscriberLength: 7, status: 'active' },

  // Area 6: Western & Central Mindanao
  { countryCode: '63', areaCode: '062', areaName: 'Zamboanga del Sur, Zamboanga Sibugay, Basilan & Zamboanga City', region: 'Zamboanga Peninsula', subscriberLength: 7, status: 'active' },
  { countryCode: '63', areaCode: '063', areaName: 'Lanao del Norte (Iligan) & Lanao del Sur', region: 'Northern Mindanao / BARMM', subscriberLength: 7, status: 'active' },
  { countryCode: '63', areaCode: '064', areaName: 'Cotabato, Maguindanao & Sultan Kudarat', region: 'SOCCSKSARGEN / BARMM', subscriberLength: 7, status: 'active' },
  { countryCode: '63', areaCode: '065', areaName: 'Zamboanga del Norte (Dipolog)', region: 'Zamboanga Peninsula', subscriberLength: 7, status: 'active' },
  { countryCode: '63', areaCode: '068', areaName: 'Sulu & Tawi-Tawi', region: 'BARMM', subscriberLength: 7, status: 'active' },

  // Area 7: Northern Luzon (Ilocos, Cordillera & Cagayan Valley)
  { countryCode: '63', areaCode: '072', areaName: 'La Union (San Fernando)', region: 'Ilocos Region', subscriberLength: 7, status: 'active' },
  { countryCode: '63', areaCode: '074', areaName: 'Benguet (Baguio), Abra, Apayao, Ifugao, Kalinga & Mt. Province', region: 'Cordillera (CAR)', subscriberLength: 7, status: 'active' },
  { countryCode: '63', areaCode: '075', areaName: 'Pangasinan (Dagupan)', region: 'Ilocos Region', subscriberLength: 7, status: 'active' },
  { countryCode: '63', areaCode: '077', areaName: 'Ilocos Norte (Laoag) & Ilocos Sur (Vigan)', region: 'Ilocos Region', subscriberLength: 7, status: 'active' },
  { countryCode: '63', areaCode: '078', areaName: 'Cagayan, Isabela, Batanes, Nueva Vizcaya & Quirino', region: 'Cagayan Valley', subscriberLength: 7, status: 'active' },

  // Area 8: Northern, Eastern & Southern Mindanao
  { countryCode: '63', areaCode: '082', areaName: 'Davao del Sur (Davao City) & Davao Occidental', region: 'Davao Region', subscriberLength: 7, status: 'active' },
  { countryCode: '63', areaCode: '083', areaName: 'South Cotabato (General Santos) & Sarangani', region: 'SOCCSKSARGEN', subscriberLength: 7, status: 'active' },
  { countryCode: '63', areaCode: '084', areaName: 'Davao del Norte (Tagum) & Davao de Oro', region: 'Davao Region', subscriberLength: 7, status: 'active' },
  { countryCode: '63', areaCode: '085', areaName: 'Agusan del Norte (Butuan) & Agusan del Sur', region: 'Caraga', subscriberLength: 7, status: 'active' },
  { countryCode: '63', areaCode: '086', areaName: 'Surigao del Norte, Surigao del Sur & Dinagat Islands', region: 'Caraga', subscriberLength: 7, status: 'active' },
  { countryCode: '63', areaCode: '087', areaName: 'Davao Oriental (Mati)', region: 'Davao Region', subscriberLength: 7, status: 'active' },
  { countryCode: '63', areaCode: '088', areaName: 'Misamis Oriental (Cagayan de Oro), Misamis Occ., Bukidnon & Camiguin', region: 'Northern Mindanao', subscriberLength: 7, status: 'active' },
];

const specialService = /^(911|117|143|122|166)$/;

export function classifyPhilippineNumber(input: DialingClassificationInput): NumberClassificationResult {
  const accessCode = input.trunkAccessCode ?? '9';
  const rawTrimmed = input.dialedNumber.trim();
  const hasPlus = rawTrimmed.startsWith('+');
  let digits = rawTrimmed.replace(/[^0-9]/g, '');

  const activeAreas = input.areaCodes.filter((a) => a.status === 'active');
  const home = activeAreas.find((a) => a.areaCode === input.homeAreaCode);

  if (!digits) {
    return {
      destinationType: 'INVALID',
      normalizedDigits: '',
      matchedAreaCode: null,
      matchedAreaName: null,
      reason: 'No destination digits supplied.',
    };
  }

  if (input.digitInputMode === 'user') {
    if (!digits.startsWith(accessCode)) {
      return {
        destinationType: 'INVALID',
        normalizedDigits: digits,
        matchedAreaCode: null,
        matchedAreaName: null,
        reason: `Configured trunk access code '${accessCode}' is missing in user-dialed mode.`,
      };
    }
    digits = digits.slice(accessCode.length);
  } else {
    // SMDR trunk-digit mode: handle optional +63 / 0063 internationalized Philippine digits or ARS-stripped access code
    if (hasPlus && digits.startsWith('63')) {
      digits = '0' + digits.slice(2);
    } else if (hasPlus) {
      digits = '00' + digits;
    } else if (digits.startsWith('0063')) {
      digits = '0' + digits.slice(4);
    } else if (
      accessCode &&
      digits.startsWith(accessCode) &&
      (digits.length === (home?.subscriberLength ?? 8) + accessCode.length ||
        digits.slice(accessCode.length).startsWith('0'))
    ) {
      digits = digits.slice(accessCode.length);
    }
  }

  if (!digits) {
    return {
      destinationType: 'INVALID',
      normalizedDigits: '',
      matchedAreaCode: null,
      matchedAreaName: null,
      reason: 'No destination digits remain after access code normalization.',
    };
  }

  // Emergency & Special Service short codes (911, 117, 143, etc.)
  if (specialService.test(digits)) {
    return {
      destinationType: 'SPECIAL_SERVICE',
      normalizedDigits: digits,
      matchedAreaCode: null,
      matchedAreaName: null,
      reason: 'Recognized Philippine emergency or special service number.',
    };
  }

  // Toll-free numbers (1800...)
  if (/^1800\d{4,10}$/.test(digits)) {
    return {
      destinationType: 'TOLL_FREE',
      normalizedDigits: digits,
      matchedAreaCode: null,
      matchedAreaName: null,
      reason: 'Matches domestic 1800 toll-free pattern.',
    };
  }

  // International Direct Dialing (00 + country + subscriber)
  if (digits.startsWith('00')) {
    if (digits.length >= 6) {
      return {
        destinationType: 'IDD',
        normalizedDigits: digits,
        matchedAreaCode: null,
        matchedAreaName: 'International',
        reason: 'International access prefix 00 with destination country digits.',
      };
    }
    return {
      destinationType: 'INVALID',
      normalizedDigits: digits,
      matchedAreaCode: null,
      matchedAreaName: null,
      reason: 'Incomplete international IDD digit string.',
    };
  }

  // Philippine Mobile (09XXXXXXXXX — strictly 11 digits starting with 09)
  if (/^09\d{9}$/.test(digits)) {
    return {
      destinationType: 'MOBILE',
      normalizedDigits: digits,
      matchedAreaCode: '09',
      matchedAreaName: 'Philippine Mobile Network',
      reason: 'Matches 11-digit Philippine mobile number pattern (09XXXXXXXXX).',
    };
  }

  // Any other 0-prefixed number must match an active area code and exact subscriber length
  if (digits.startsWith('0')) {
    const sortedAreas = activeAreas.slice().sort((a, b) => b.areaCode.length - a.areaCode.length);
    const matched = sortedAreas.find((a) => digits.startsWith(a.areaCode));
    if (!matched) {
      return {
        destinationType: 'INVALID',
        normalizedDigits: digits,
        matchedAreaCode: null,
        matchedAreaName: null,
        reason: 'No matching area code in active Philippine numbering directory.',
      };
    }
    const subscriberLen = digits.length - matched.areaCode.length;
    if (subscriberLen !== matched.subscriberLength) {
      return {
        destinationType: 'INVALID',
        normalizedDigits: digits,
        matchedAreaCode: matched.areaCode,
        matchedAreaName: matched.areaName,
        reason: `Expected ${matched.subscriberLength} subscriber digits for ${matched.areaName} (${matched.areaCode}), received ${subscriberLen}.`,
      };
    }
    return {
      destinationType: matched.areaCode === input.homeAreaCode ? 'LOCAL' : 'NDD',
      normalizedDigits: digits,
      matchedAreaCode: matched.areaCode,
      matchedAreaName: matched.areaName,
      reason:
        matched.areaCode === input.homeAreaCode
          ? `${matched.areaName} (${matched.areaCode}) matches PBX home area.`
          : `${matched.areaName} (${matched.areaCode}) is domestic long-distance (NDD) from home area ${input.homeAreaCode}.`,
    };
  }

  // Local subscriber number dialed without area code
  if (!home) {
    return {
      destinationType: 'UNKNOWN',
      normalizedDigits: digits,
      matchedAreaCode: null,
      matchedAreaName: null,
      reason: `Home area code ${input.homeAreaCode} not found in directory.`,
    };
  }

  if (digits.length === home.subscriberLength) {
    return {
      destinationType: 'LOCAL',
      normalizedDigits: digits,
      matchedAreaCode: home.areaCode,
      matchedAreaName: home.areaName,
      reason: `Matches ${home.areaName} (${home.areaCode}) ${home.subscriberLength}-digit local subscriber length.`,
    };
  }

  return {
    destinationType: 'INVALID',
    normalizedDigits: digits,
    matchedAreaCode: home.areaCode,
    matchedAreaName: home.areaName,
    reason: `Incorrect local subscriber length (${digits.length}); ${home.areaName} requires ${home.subscriberLength} digits.`,
  };
}

export function getSmdrOutcome(completionStatus: string | null, durationSec: number): CallOutcome {
  const code = completionStatus?.toUpperCase();
  if (code === 'B') return 'BUSY';
  if (code === 'D') return 'DND';
  if (code === 'E' || code === 'F') return 'FAILED';
  if (code === 'O') return 'TOLL_DENIED';
  if (code === 'U' || durationSec === 0) return 'UNANSWERED';
  return 'ANSWERED';
}

function isInternalExtensionToken(value: string): boolean {
  return /^\d{3,7}$/.test(value.trim());
}

function isLikelyExternalNumber(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  const digits = trimmed.replace(/[^0-9]/g, '');
  if (!digits) return false;
  return trimmed.startsWith('+') || digits.startsWith('00') || digits.length >= 7;
}

function extractOutboundDialedDigits(
  dialedDigits: string,
  callingParty: string,
  trunkAccessCode: string
): string {
  const tokens = dialedDigits.trim().split(/\s+/).filter(Boolean);
  if (tokens.length >= 2) {
    const first = tokens[0];
    const rest = tokens.slice(1).join('');
    if (first === callingParty.trim()) {
      return rest;
    }
    if (tokens.length === 2 && isInternalExtensionToken(first) && first !== trunkAccessCode && isLikelyExternalNumber(tokens[1])) {
      return tokens[1];
    }
  }
  return dialedDigits;
}

// A shared channel can carry both PSTN and inter-PBX calls. Only infer a
// private leg from a matching local station and a separate remote extension.
// Seven-digit local numbers, service codes and access prefixes are ambiguous.
export function privateTrunkPeer(calling: string, called: string, digits: string | null, ani?: string | null, dnis?: string | null) {
  const station = (n: string) => /^[1-9]\d{2,5}$/.test(n) && !specialService.test(n) && !n.startsWith('1800');
  const tokens = digits?.trim().split(/\s+/) ?? [];
  if (tokens.length !== 2 || !tokens.every(station)) return null;
  const [from, to] = tokens;
  if (/^[TXC]/i.test(called.trim()) && from === calling.trim()) return to;
  if (/^[TXC]/i.test(calling.trim()) && to === called.trim() &&
      (!ani?.trim() || ani.trim() === from) && (!dnis?.trim() || dnis.trim() === to)) return from;
  return null;
}

// Only call this for a mapped private ingress and a distinct public egress.
// MiVB can put the remote station in the digits, in ANI, or in both.
export function classifyTrunkToTrunk(params: Omit<DialingClassificationInput, 'dialedNumber'> & {
  callingParty: string;
  calledParty: string;
  dialedDigits: string | null;
  ani: string | null;
  dnis?: string | null;
  outcome: CallOutcome;
}): FullCallClassification | null {
  const tokens = params.dialedDigits?.trim().split(/\s+/).filter(Boolean) ?? [];
  const ani = params.ani?.trim() || '';
  const dnis = params.dnis?.trim() || '';
  const station = (n: string) => /^[1-9]\d{2,5}$/.test(n) && n !== params.trunkAccessCode;
  const pair = tokens.length === 2 && station(tokens[0]);
  const origin = pair ? tokens[0] : ani;
  // Leave external caller IDs, inbound DID signatures and conflicting stations
  // to the existing inbound/transit rules. Never concatenate two extensions.
  if ((ani && (!station(ani) || ani !== origin)) || (tokens.length > 1 && !pair)) return null;
  const target = pair ? tokens[1] : tokens[0] || (origin ? dnis : '');
  if (!/^\+?\d{7,}$/.test(target) || (dnis && dnis !== target)) return null;

  const number = classifyPhilippineNumber({ ...params, dialedNumber: target });
  return {
    direction: 'OUTBOUND',
    destinationType: number.destinationType,
    outcome: params.outcome,
    originatingExtension: origin || null,
    normalizedDigits: number.normalizedDigits,
    matchedAreaCode: number.matchedAreaCode,
    reason: `Trunk-to-Trunk via private ${params.callingParty} and public ${params.calledParty}. ${number.reason}`,
  };
}

export function classifyCallLeg(params: {
  callingParty: string;
  calledParty: string;
  dialedDigits: string | null;
  ani: string | null;
  dnis?: string | null;
  homeAreaCode: string;
  trunkAccessCode: string;
  digitInputMode: 'user' | 'smdr';
  areaCodes: AreaCodeRule[];
  isPrivateTieTrunk?: boolean;
  isPrivateToPublic?: boolean;
} & ({ completionStatus: string; durationSec: number } | { outcome: CallOutcome })): FullCallClassification {
  const isTrunk = (p: string) => /^[TXC]/i.test(p.trim());
  const callingIsTrunk = isTrunk(params.callingParty);
  const calledIsTrunk = isTrunk(params.calledParty);

  const outcome = 'outcome' in params ? params.outcome : getSmdrOutcome(params.completionStatus, params.durationSec);

  const aniClean = params.ani?.trim() ?? '';
  const dnisClean = params.dnis?.trim() ?? '';
  const dialedTokens = (params.dialedDigits ?? '').trim().split(/\s+/).filter(Boolean);

  if (callingIsTrunk && calledIsTrunk && params.isPrivateToPublic && !params.isPrivateTieTrunk) {
    const outbound = classifyTrunkToTrunk({ ...params, outcome });
    if (outbound) return outbound;
  }

  const peer = privateTrunkPeer(params.callingParty, params.calledParty, params.dialedDigits, aniClean, dnisClean);
  if (peer || (params.isPrivateTieTrunk && (callingIsTrunk || calledIsTrunk))) {
    return {
      direction: 'PRIVATE_TRUNK',
      destinationType: 'PRIVATE_TRUNK',
      outcome,
      normalizedDigits: peer || (callingIsTrunk ? aniClean || dialedTokens[0] || params.calledParty
        : extractOutboundDialedDigits(params.dialedDigits ?? '', params.callingParty, params.trunkAccessCode)),
      matchedAreaCode: null,
      reason: peer ? 'Inter-PBX extension pair routed through a trunk.' : 'Routed over a configured private trunk.',
    };
  }

  // Step 1: Classify direction from SMDR call fields & trunk mappings BEFORE numbering classification
  let direction: CallDirection = 'UNKNOWN';
  if (callingIsTrunk && calledIsTrunk) {
    const hasMatchedAniAndExt =
      dialedTokens.length >= 2 &&
      isLikelyExternalNumber(dialedTokens[0]) &&
      isInternalExtensionToken(dialedTokens[1]) &&
      (!aniClean || dialedTokens[0] === aniClean);
    const hasInboundDnisAndAni =
      Boolean(dnisClean) &&
      isInternalExtensionToken(dnisClean) &&
      (!aniClean || isLikelyExternalNumber(aniClean));
    const hasAniOnly =
      Boolean(aniClean) &&
      isLikelyExternalNumber(aniClean) &&
      (dialedTokens.length === 0 || (dialedTokens.length === 1 && dialedTokens[0] === aniClean));

    direction = hasMatchedAniAndExt || hasInboundDnisAndAni || hasAniOnly ? 'INBOUND' : 'TRANSIT';
  } else if (!callingIsTrunk && calledIsTrunk) {
    direction = 'OUTBOUND';
  } else if (callingIsTrunk && !calledIsTrunk) {
    direction = 'INBOUND';
  } else if (
    (isInternalExtensionToken(params.callingParty) && isInternalExtensionToken(params.calledParty)) ||
    ('completionStatus' in params && params.completionStatus?.toUpperCase() === 'I')
  ) {
    direction = 'INTERNAL';
  }

  if (direction === 'INTERNAL') {
    return {
      direction: 'INTERNAL',
      destinationType: 'INTERNAL',
      outcome,
      normalizedDigits: params.calledParty,
      matchedAreaCode: null,
      reason: 'Internal station-to-station call.',
    };
  }

  if (direction === 'TRANSIT') {
    return {
      direction: 'TRANSIT',
      destinationType: 'TRANSIT',
      outcome,
      normalizedDigits: params.dialedDigits ?? params.calledParty,
      matchedAreaCode: null,
      reason: 'Tandem trunk-to-trunk transit call.',
    };
  }

  if (direction === 'INBOUND') {
    const callerFromDialed =
      dialedTokens.length >= 2 && isLikelyExternalNumber(dialedTokens[0]) && isInternalExtensionToken(dialedTokens[1])
        ? dialedTokens[0]
        : params.dialedDigits ?? '';
    const callerNum = aniClean || callerFromDialed;
    if (!callerNum) {
      return {
        direction: 'INBOUND',
        destinationType: 'UNKNOWN',
        outcome,
        normalizedDigits: '',
        matchedAreaCode: null,
        reason: 'Inbound trunk call with withheld or unavailable ANI.',
      };
    }
    const originCheck = classifyPhilippineNumber({
      homeAreaCode: params.homeAreaCode,
      trunkAccessCode: params.trunkAccessCode,
      digitInputMode: 'smdr',
      dialedNumber: callerNum,
      areaCodes: params.areaCodes,
    });
    return {
      direction: 'INBOUND',
      destinationType: originCheck.destinationType === 'INVALID' ? 'UNKNOWN' : originCheck.destinationType,
      outcome,
      normalizedDigits: originCheck.normalizedDigits,
      matchedAreaCode: originCheck.matchedAreaCode,
      reason: `Inbound call; origin classified as ${originCheck.destinationType} (${originCheck.reason})`,
    };
  }

  if (direction === 'OUTBOUND') {
    const numberToClassify = params.dialedDigits
      ? extractOutboundDialedDigits(params.dialedDigits, params.callingParty, params.trunkAccessCode)
      : '';
    if (!numberToClassify) {
      return {
        direction: 'OUTBOUND',
        destinationType: 'UNKNOWN',
        outcome,
        normalizedDigits: '',
        matchedAreaCode: null,
        reason: 'Outbound trunk seizure with no dialed digits recorded.',
      };
    }
    const numResult = classifyPhilippineNumber({
      homeAreaCode: params.homeAreaCode,
      trunkAccessCode: params.trunkAccessCode,
      digitInputMode: params.digitInputMode,
      dialedNumber: numberToClassify,
      areaCodes: params.areaCodes,
    });
    return {
      direction: 'OUTBOUND',
      destinationType: numResult.destinationType,
      outcome,
      normalizedDigits: numResult.normalizedDigits,
      matchedAreaCode: numResult.matchedAreaCode,
      reason: numResult.reason,
    };
  }

  return {
    direction: 'UNKNOWN',
    destinationType: 'UNKNOWN',
    outcome,
    normalizedDigits: params.dialedDigits ?? '',
    matchedAreaCode: null,
    reason: 'Unable to determine call direction from SMDR party fields.',
  };
}
