// AIDIAG-003 (FR-123): the bundled known-externals table
// (resources/c4/known-externals.json) maps package names to external system
// names by ecosystem; unknown packages map to nothing and stay out of C4.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import {
  KNOWN_EXTERNALS_PATH,
  KNOWN_EXTERNAL_ECOSYSTEMS,
  loadKnownExternals,
  lookupExternal,
  importUsesPackage,
} from '../../../../src/main/ai/diagramSkeletons/knownExternals.js';

describe('known-externals table', () => {
  it('lives at resources/c4/known-externals.json and covers npm, PyPI, Maven, NuGet, Go and Cargo', () => {
    expect(KNOWN_EXTERNALS_PATH.replace(/\\/g, '/')).toMatch(/resources\/c4\/known-externals\.json$/);
    const raw = JSON.parse(fs.readFileSync(KNOWN_EXTERNALS_PATH, 'utf8'));
    // Keys are the metric_dependency ecosystem ids; labels are the names users know.
    expect(Object.keys(raw.ecosystems).sort()).toEqual(expect.arrayContaining(['crates', 'go', 'maven', 'npm', 'nuget', 'pypi']));
    expect(KNOWN_EXTERNAL_ECOSYSTEMS).toEqual(expect.arrayContaining(['npm', 'pypi', 'maven', 'nuget', 'go', 'crates']));
    const labels = Object.values(raw.ecosystems).map((e) => e.label);
    expect(labels).toEqual(expect.arrayContaining(['npm', 'PyPI', 'Maven', 'NuGet', 'Go', 'Cargo']));
    for (const eco of KNOWN_EXTERNAL_ECOSYSTEMS) {
      expect(Object.keys(raw.ecosystems[eco].packages).length).toBeGreaterThan(3);
    }
    expect(() => loadKnownExternals()).not.toThrow();
  });

  it('maps stripe to Stripe in every ecosystem, with each ecosystem’s naming rules', () => {
    expect(lookupExternal('npm', 'stripe')).toBe('Stripe');
    expect(lookupExternal('pypi', 'stripe')).toBe('Stripe');
    expect(lookupExternal('maven', 'com.stripe:stripe-java')).toBe('Stripe');
    expect(lookupExternal('nuget', 'Stripe.net')).toBe('Stripe');
    expect(lookupExternal('go', 'github.com/stripe/stripe-go/v76')).toBe('Stripe');
    expect(lookupExternal('crates', 'async-stripe')).toBe('Stripe');
  });

  it('normalises names (PyPI separators and case, Cargo underscores, NuGet case) and matches prefixes', () => {
    expect(lookupExternal('pypi', 'Google_Cloud.Storage')).toBe(lookupExternal('pypi', 'google-cloud-storage'));
    expect(lookupExternal('nuget', 'stripe.NET')).toBe('Stripe');
    expect(lookupExternal('crates', 'async_stripe')).toBe('Stripe');
    expect(lookupExternal('npm', '@aws-sdk/client-s3')).toBe('AWS');
    expect(lookupExternal('npm', '@sentry/node')).toBe('Sentry');
  });

  it('leaves unknown packages out (null), and unknown ecosystems too', () => {
    expect(lookupExternal('npm', 'left-pad')).toBeNull();
    expect(lookupExternal('npm', 'express')).toBeNull();
    expect(lookupExternal('npm', 'stripe-like-but-not')).toBeNull();
    expect(lookupExternal('hex', 'stripe')).toBeNull();
    expect(lookupExternal('npm', '')).toBeNull();
  });

  it('matches import specifiers to the package they come from', () => {
    expect(importUsesPackage('npm', 'stripe', 'stripe')).toBe(true);
    expect(importUsesPackage('npm', '@aws-sdk/client-s3/dist/x', '@aws-sdk/client-s3')).toBe(true);
    expect(importUsesPackage('npm', './stripe', 'stripe')).toBe(false);
    expect(importUsesPackage('npm', 'stripe-mock', 'stripe')).toBe(false);
    expect(importUsesPackage('pypi', 'google.cloud.storage', 'google-cloud-storage')).toBe(true);
    expect(importUsesPackage('go', 'github.com/stripe/stripe-go/v76/charge', 'github.com/stripe/stripe-go/v76')).toBe(true);
    expect(importUsesPackage('maven', 'com.stripe.model.Charge', 'com.stripe:stripe-java')).toBe(true);
    expect(importUsesPackage('nuget', 'Stripe', 'Stripe.net')).toBe(true);
    expect(importUsesPackage('crates', 'async_stripe::Client', 'async-stripe')).toBe(true);
  });
});
