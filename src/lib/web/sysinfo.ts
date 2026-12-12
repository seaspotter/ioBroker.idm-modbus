import type { PlannedObject } from '../object-tree';
import { localized } from '../translations';
import { channelObject, stateObject } from './objects';
import { findPage } from './io';

/** Runtime of the operating states the Navigator lists on its system information page. */
export type SystemRuntimeKind = 'heating' | 'cooling' | 'hot_water' | 'defrost';

/** One stage (compressor stage) or the second heat generator: lifetime hours and switching cycles (starts). */
export interface SystemStage {
    /** operating hours, `null` where the page shows none */
    hours: number | null;
    /** switching cycles (starts), `null` where the page shows none */
    cycles: number | null;
}

/** What the Navigator's page "System Informationen" reports (lifetime values counted by the Navigator itself). */
export interface SystemInfo {
    /** software version of the Navigator, e.g. `20.23-245-g1e1972798` */
    softwareVersion: string | null;
    /** hours the controller has been online */
    controllerHours: number | null;
    /** compressor stages by number (`Stufe 1` is 1) */
    stages: Record<number, SystemStage>;
    /** the second heat generator (electric heating rod, boiler) */
    heater2: SystemStage;
    /** operating hours by state */
    runtime: Partial<Record<SystemRuntimeKind, number>>;
}

/** Highest stage number that gets states (the Navigator has up to four compressors). */
const MAX_STAGE = 4;

const RUNTIME_LABELS: Record<string, SystemRuntimeKind> = {
    heizen: 'heating',
    kühlen: 'cooling',
    warmwasser: 'hot_water',
    abtauen: 'defrost',
};

/**
 * A number with an optional unit suffix (`16581.4h`, `14702.0`).
 *
 * @param text the cell
 */
function numberOf(text: string): number | null {
    const match = /^(\d+(?:\.\d+)?)\s*h?$/.exec(text); // counters are never negative
    return match ? Number(match[1]) : null;
}

/**
 * Read the page "System Informationen" (`INFOSYS` in `data/settings.php`): an HTML table of `<td>label</td><td>value</td>` rows with the
 * German labels of the Navigator. Only the rows the adapter knows are taken; the myIDM id and all other rows are neither read nor kept.
 *
 * @param settings the parsed `data/settings.php`
 * @returns `null` where the page is not there
 */
export function parseSystemInfo(settings: unknown): SystemInfo | null {
    const page = findPage(settings, 'INFOSYS');
    if (!page || typeof page.value !== 'string') {
        return null;
    }
    const info: SystemInfo = {
        softwareVersion: null,
        controllerHours: null,
        stages: {},
        heater2: { hours: null, cycles: null },
        runtime: {},
    };
    const stage = (n: number): SystemStage => (info.stages[n] ??= { hours: null, cycles: null });
    for (const row of page.value.matchAll(/<tr>\s*<td>([^<]*)<\/td>\s*<td>([^<]*)<\/td>\s*<\/tr>/g)) {
        const label = row[1]
            .replace(/&nbsp;?/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase();
        const text = row[2].replace(/&nbsp;?/g, ' ').trim();
        const value = numberOf(text);
        let match: RegExpExecArray | null;
        if (label === 'software version') {
            info.softwareVersion = text || null;
        } else if (label === 'regler online') {
            info.controllerHours = value;
        } else if ((match = /^(laufzeit|schaltzyklen) stufe (\d)$/.exec(label)) && Number(match[2]) <= MAX_STAGE) {
            stage(Number(match[2]))[match[1] === 'laufzeit' ? 'hours' : 'cycles'] = value;
        } else if ((match = /^(laufzeit|schaltzyklen) 2\.wärmeerzeuger$/.exec(label))) {
            info.heater2[match[1] === 'laufzeit' ? 'hours' : 'cycles'] = value;
        } else if ((match = /^laufzeit (\S+)$/.exec(label)) && match[1] in RUNTIME_LABELS && value !== null) {
            info.runtime[RUNTIME_LABELS[match[1]]] = value;
        }
    }
    return info;
}

/** The planned objects and current values of the system information states. */
export interface SystemInfoStates {
    /** channels and states */
    objects: PlannedObject[];
    /** value per state id */
    values: Map<string, number | string | null>;
}

const RUNTIME_NAMES: Record<SystemRuntimeKind, string> = {
    heating: 'Heating',
    cooling: 'Cooling',
    hot_water: 'Hot water',
    defrost: 'Defrost',
};

/** Channels above the lifetime counters, which sit next to the ones the statistics module counts itself. */
const STATISTICS_CHANNELS: [string, string][] = [
    ['stats', 'Statistics'],
    ['stats.runtime', 'Operating hours and starts'],
];

/**
 * Turn the system information into states. The software version, the hours the controller is online, the second heat generator and
 * the hours per operating state go below `web.system`. The lifetime hours and starts of a compressor stage (and the defrost hours)
 * go next to the counters the adapter keeps itself, `stats.runtime.compressorN.*_lifetime`, so that one place shows both "since the
 * adapter started" and "in the Navigator's lifetime". Only what the page reports is planned.
 *
 * @param info the parsed page
 */
export function buildSystemInfoStates(info: SystemInfo): SystemInfoStates {
    const objects: PlannedObject[] = [channelObject('web.system', 'System information')];
    const values = new Map<string, number | string | null>();
    const state = (...args: Parameters<typeof stateObject>): void => {
        objects.push(stateObject(...args));
    };
    const lifetimeParents = (): void => {
        if (!objects.some(o => o.id === 'stats')) {
            STATISTICS_CHANNELS.forEach(([id, name]) => objects.push(channelObject(id, name)));
        }
    };
    if (info.softwareVersion !== null) {
        state('web.system.software_version', 'Software version', 'string', 'text');
        values.set('web.system.software_version', info.softwareVersion);
    }
    if (info.controllerHours !== null) {
        state('web.system.controller_online_hours', 'Controller online time', 'number', 'value', 'h');
        values.set('web.system.controller_online_hours', info.controllerHours);
    }
    const counters = (base: string, counted: SystemStage): void => {
        if (counted.hours !== null) {
            state(`${base}.hours_lifetime`, 'Operating hours in total (Navigator)', 'number', 'value', 'h');
            values.set(`${base}.hours_lifetime`, counted.hours);
        }
        if (counted.cycles !== null) {
            state(`${base}.starts_lifetime`, 'Starts in total (Navigator)', 'number', 'value');
            values.set(`${base}.starts_lifetime`, counted.cycles);
        }
    };
    for (const [n, counted] of Object.entries(info.stages)) {
        lifetimeParents();
        objects.push({
            id: `stats.runtime.compressor${n}`,
            object: { type: 'channel', common: { name: localized('Compressor {n}', { n }) }, native: {} },
        });
        counters(`stats.runtime.compressor${n}`, counted);
    }
    if (info.runtime.defrost !== undefined) {
        lifetimeParents();
        objects.push(channelObject('stats.runtime.defrost', 'Defrost'));
        counters('stats.runtime.defrost', { hours: info.runtime.defrost, cycles: null });
    }
    if (info.heater2.hours !== null || info.heater2.cycles !== null) {
        objects.push(channelObject('web.system.heater2', 'Second heat generator'));
        state('web.system.heater2.hours', 'Operating hours in total (Navigator)', 'number', 'value', 'h');
        state('web.system.heater2.starts', 'Starts in total (Navigator)', 'number', 'value');
        values.set('web.system.heater2.hours', info.heater2.hours);
        values.set('web.system.heater2.starts', info.heater2.cycles);
    }
    const kinds = Object.keys(info.runtime) as SystemRuntimeKind[];
    if (kinds.length) {
        objects.push(channelObject('web.system.runtime', 'Operating hours by operating state'));
        for (const kind of kinds) {
            state(`web.system.runtime.${kind}`, RUNTIME_NAMES[kind], 'number', 'value', 'h');
            values.set(`web.system.runtime.${kind}`, info.runtime[kind] ?? null);
        }
    }
    return { objects, values };
}
