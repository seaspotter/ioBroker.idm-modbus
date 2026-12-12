import { expect } from 'chai';
import { ok } from '../modbus/result';
import type { PlannedObject } from '../object-tree';
import { buildSystemInfoStates, parseSystemInfo } from './sysinfo';
import { WebRunner, type WebHost } from './runner';

/** The table of the page "System Informationen" as a Navigator 2.0 sends it (id and software version made up). */
const TABLE =
    '<table id="idm_info"><tr><td>Software Version</td><td>20.1-1-gabcdef</td></tr>' +
    '<tr><td>myIDMID</td><td>m1@secret</td></tr>' +
    '<tr><td>Regler Online</td><td>63215.0h</td></tr>' +
    '<tr><td>Laufzeit Stufe&nbsp1</td><td>16581.4h</td></tr>' +
    '<tr><td>Schaltzyklen Stufe&nbsp1</td><td>14702.0</td></tr>' +
    '<tr><td>Laufzeit 2.Wärmeerzeuger</td><td>3.1h</td></tr>' +
    '<tr><td>Schaltzyklen 2.Wärmeerzeuger</td><td>2.0</td></tr>' +
    '<tr><td>Laufzeit Heizen</td><td>13951.2h</td></tr>' +
    '<tr><td>Laufzeit Kühlen</td><td>768.4h</td></tr>' +
    '<tr><td>Laufzeit Warmwasser</td><td>1457.1h</td></tr>' +
    '<tr><td>Laufzeit Abtauen</td><td>404.4h</td></tr></table>';

/**
 * Where the page sits in the settings tree (nested like the real one).
 *
 * @param value the HTML table
 */
const settings = (value: string): unknown => [
    { edesc: '_X', items: [{ edesc: '_SYSTEM_INFO', id: 'INFOSYS', type: 'info', value }] },
];

describe('system information of the web interface', () => {
    it('reads the lifetime hours, starts and the software version', () => {
        const info = parseSystemInfo(settings(TABLE));
        expect(info).to.deep.equal({
            softwareVersion: '20.1-1-gabcdef',
            controllerHours: 63215,
            stages: { 1: { hours: 16581.4, cycles: 14702 } },
            heater2: { hours: 3.1, cycles: 2 },
            runtime: { heating: 13951.2, cooling: 768.4, hot_water: 1457.1, defrost: 404.4 },
        });
    });

    it('never keeps the myIDM id and ignores unknown or broken rows', () => {
        const info = parseSystemInfo(
            settings(
                `${TABLE.replace('</table>', '')}<tr><td>Laufzeit Stufe 9</td><td>1h</td></tr><tr><td>Laufzeit Heizen</td><td>n/a</td></tr><tr><td>Something</td><td>1</td></tr></table>`,
            ),
        );
        expect(JSON.stringify(info)).to.not.contain('secret');
        expect(info?.stages).to.have.keys(['1']);
        expect(info?.runtime.heating).to.equal(13951.2); // the unreadable second row did not overwrite it
    });

    it('ignores a negative counter', () => {
        const info = parseSystemInfo(
            settings(
                '<table><tr><td>Schaltzyklen Stufe 1</td><td>-3.0</td></tr><tr><td>Laufzeit Stufe 1</td><td>5.0h</td></tr></table>',
            ),
        );
        expect(info?.stages[1]).to.deep.equal({ hours: 5, cycles: null });
    });

    it('returns null without the page and reads several stages', () => {
        expect(parseSystemInfo({})).to.equal(null);
        expect(parseSystemInfo(settings(42 as unknown as string))).to.equal(null);
        const two = parseSystemInfo(
            settings(
                '<table><tr><td>Laufzeit Stufe 2</td><td>5.5h</td></tr><tr><td>Schaltzyklen Stufe 2</td><td>7</td></tr></table>',
            ),
        );
        expect(two?.stages[2]).to.deep.equal({ hours: 5.5, cycles: 7 });
    });

    it('plans a channel per group, units and only what the page reports', () => {
        const states = buildSystemInfoStates(parseSystemInfo(settings(TABLE))!);
        const ids = states.objects.map(o => o.id);
        expect(ids).to.include.members([
            'web.system',
            'web.system.software_version',
            'web.system.controller_online_hours',
            'stats',
            'stats.runtime',
            'stats.runtime.compressor1',
            'stats.runtime.compressor1.hours_lifetime',
            'stats.runtime.compressor1.starts_lifetime',
            'stats.runtime.defrost.hours_lifetime',
            'web.system.heater2.starts',
            'web.system.runtime.hot_water',
        ]);
        expect(states.values.get('stats.runtime.compressor1.starts_lifetime')).to.equal(14702);
        expect(states.values.get('web.system.runtime.defrost')).to.equal(404.4);
        const only = buildSystemInfoStates(parseSystemInfo(settings('<table></table>'))!);
        expect(only.objects.map(o => o.id)).to.deep.equal(['web.system']);
        // every state has its channel above it
        const set = new Set(ids);
        for (const id of ids.filter(i => i.split('.').length > 2)) {
            expect(set.has(id.split('.').slice(0, -1).join('.')), id).to.equal(true);
        }
    });

    it('is published by the runner once and again only when a value changes', async () => {
        let table = TABLE;
        const created: string[] = [];
        const published: [string, unknown][] = [];
        const host: WebHost = {
            now: () => 0,
            log: { debug: () => undefined, info: () => undefined, warn: () => undefined },
            timers: { setInterval: () => 1, clearInterval: () => undefined },
            getData: name =>
                Promise.resolve(ok(name === 'settings' ? settings(table) : name === 'heatpump' ? { hk: [] } : [])),
            sleep: () => Promise.resolve(),
            createObjects: (objects: PlannedObject[]) => {
                created.push(...objects.map(o => o.id));
                return Promise.resolve();
            },
            publish: (id, value) => void published.push([id, value]),
            setRoomName: () => undefined,
            setCircuitName: () => undefined,
            existingIds: () => Promise.resolve([]),
            hasModbusValue: () => false,
            hasModbusRoom: () => false,
        };
        const isSystem = (id: string): boolean => id.startsWith('web.system.') || id.startsWith('stats.runtime.');
        const runner = new WebRunner(host, { intervalMs: 60000, statisticsIntervalMs: 0 });
        await runner.tick();
        const first = published.filter(([id]) => isSystem(id)).length;
        expect(first).to.equal(11);
        await runner.tick();
        expect(published.filter(([id]) => isSystem(id))).to.have.length(first);
        table = TABLE.replace('14702.0', '14703.0');
        await runner.tick();
        expect(published.at(-1)).to.deep.equal(['stats.runtime.compressor1.starts_lifetime', 14703]);
        expect(created.filter(id => id === 'stats.runtime.compressor1.starts_lifetime')).to.have.length(1);
    });
});
