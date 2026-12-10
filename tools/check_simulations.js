#!/usr/bin/env node
'use strict';

const { spawnSync } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const rawGames = process.env.SIM_GAMES || process.argv[2] || '30';
const games = Number(rawGames);

if (!Number.isSafeInteger(games) || games < 1 || games > 10000) {
    console.error(`SIM_GAMES must be an integer from 1 to 10000; received: ${rawGames}`);
    process.exit(2);
}

function run(script) {
    const result = spawnSync(process.execPath, [path.join(root, 'tools', script), String(games)], {
        cwd: root,
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024
    });

    if (result.error) throw result.error;
    if (result.status !== 0) {
        throw new Error(`${script} exited ${result.status}:\n${result.stderr || result.stdout}`);
    }

    try {
        return JSON.parse(result.stdout);
    } catch (error) {
        throw new Error(`${script} did not emit valid JSON: ${error.message}\n${result.stdout}`);
    }
}

const failures = [];
function requireMetric(label, value, expected) {
    if (value !== expected) failures.push(`${label}: expected ${expected}, got ${value}`);
}
function requireFinite(label, value) {
    if (!Number.isFinite(value)) failures.push(`${label}: expected a finite number, got ${value}`);
}
function report(name, summary, metrics) {
    const current = summary.current;
    if (!current) throw new Error(`${name} simulator output has no current summary`);
    const parts = metrics.map(([key, label]) => `${label}=${current[key]}`).join(', ');
    console.log(`${name} (${games} deals): ${parts}`);
}

try {
    const guandan = run('simulate_guandan.js');
    const g = guandan.current;
    if (!g) throw new Error('Guandan simulator output has no current summary');
    requireFinite('Guandan finishedRate', g.finishedRate);
    requireFinite('Guandan conservedRate', g.conservedRate);
    requireMetric('Guandan finishedRate', g.finishedRate, 1);
    requireMetric('Guandan conservedRate', g.conservedRate, 1);
    requireMetric('Guandan illegal-action/state errors', g.errors, 0);
    requireMetric('Guandan stalled deals', g.stalled, 0);
    report('Guandan', guandan, [['finishedRate', 'finished'], ['conservedRate', 'conserved'], ['errors', 'errors'], ['stalled', 'stalled']]);

    const shengji = run('simulate_shengji.js');
    const s = shengji.current;
    if (!s) throw new Error('Shengji simulator output has no current summary');
    requireFinite('Shengji completionRate', s.completionRate);
    requireFinite('Shengji remainingAverage', s.remainingAverage);
    requireMetric('Shengji completionRate', s.completionRate, 1);
    requireMetric('Shengji remainingAverage', s.remainingAverage, 0);
    requireMetric('Shengji illegal-action/state errors', s.errors, 0);
    report('Shengji', shengji, [['completionRate', 'completed'], ['remainingAverage', 'cards-left avg'], ['errors', 'errors']]);

    if (failures.length) {
        console.error('\nSimulation quality gate FAILED:');
        failures.forEach(failure => console.error(`- ${failure}`));
        process.exitCode = 1;
    } else {
        console.log('Simulation quality gate passed.');
    }
} catch (error) {
    console.error(`Simulation quality gate could not run: ${error.message}`);
    process.exitCode = 1;
}
