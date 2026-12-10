import type { PlannedObject } from '../object-tree';
import { localized } from '../translations';

/**
 * A channel object.
 *
 * @param id id relative to the instance
 * @param name English name (translated through the dictionary) or, with `translate` off, the text as it is
 * @param translate whether `name` is a dictionary text
 */
export function channelObject(id: string, name: string, translate = true): PlannedObject {
    return { id, object: { type: 'channel', common: { name: translate ? localized(name) : name }, native: {} } };
}

/**
 * A read-only state object with a translated name.
 *
 * @param id id relative to the instance
 * @param name English name (a dictionary text)
 * @param type value type
 * @param role ioBroker role
 * @param unit unit, if any
 */
export function stateObject(
    id: string,
    name: string,
    type: 'boolean' | 'string' | 'number',
    role: string,
    unit?: string,
): PlannedObject {
    return {
        id,
        object: {
            type: 'state',
            common: { name: localized(name), type, role, read: true, write: false, ...(unit ? { unit } : {}) },
            native: {},
        },
    };
}

/**
 * The two reachability states of the web interface: `web.connected` (role `indicator.reachable`, deprecated but kept so that scripts and
 * visualisations keep working) and its inverse `web.unreachable` (role `indicator.maintenance.unreach`, which the type detector of
 * vis and iot needs to tell a device is offline).
 */
export function reachabilityObjects(): PlannedObject[] {
    return [
        stateObject('web.connected', 'Web interface reachable', 'boolean', 'indicator.reachable'),
        stateObject('web.unreachable', 'Web interface unreachable', 'boolean', 'indicator.maintenance.unreach'),
    ];
}

/**
 * Publish both reachability states together, so that they can never disagree.
 *
 * @param publish sets a state (acknowledged)
 * @param reached whether the web interface answered
 */
export function publishReachability(publish: (id: string, value: boolean) => void, reached: boolean): void {
    publish('web.connected', reached);
    publish('web.unreachable', !reached);
}
