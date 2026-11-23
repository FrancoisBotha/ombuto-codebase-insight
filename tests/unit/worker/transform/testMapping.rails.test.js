// Rails test mapping (RAILS-008, epic 31 FR-187): inside a detected Rails app
// root, spec/<type>/**/x_spec.rb and test/<type>/**/x_test.rb map to
// app/<type>/**/x.rb, and request specs / integration tests map to the
// controller of the same resource name. Paths are relative to each app root,
// so monorepos work.
import { describe, it, expect } from 'vitest';
import { testSourceLinks, mapTestsToSources } from '../../../../src/worker/transform/testMapping.js';

const rb = (p) => ({ path: p, language: 'ruby' });
const links = (paths, railsAppRoots, importEdges = []) =>
  testSourceLinks({ files: paths.map(rb), importEdges, railsAppRoots }).map((l) => [l.testPath, l.sourcePath, l.byName, l.byImport]);

describe('Rails test mapping · spec/<type> and test/<type> to app/<type>', () => {
  it('maps every app subfolder type, not just models (and picks the same type over a same-named file elsewhere)', () => {
    expect(
      links(
        [
          'app/models/user.rb',
          'app/services/user.rb',
          'app/jobs/cleanup_job.rb',
          'app/mailers/user_mailer.rb',
          'app/policies/invoice_policy.rb',
          'app/controllers/users_controller.rb',
          'spec/models/user_spec.rb',
          'spec/services/user_spec.rb',
          'spec/jobs/cleanup_job_spec.rb',
          'test/mailers/user_mailer_test.rb',
          'test/policies/invoice_policy_test.rb',
          'test/controllers/users_controller_test.rb',
        ],
        [''],
      ),
    ).toEqual([
      ['spec/jobs/cleanup_job_spec.rb', 'app/jobs/cleanup_job.rb', true, false],
      ['spec/models/user_spec.rb', 'app/models/user.rb', true, false],
      ['spec/services/user_spec.rb', 'app/services/user.rb', true, false],
      ['test/controllers/users_controller_test.rb', 'app/controllers/users_controller.rb', true, false],
      ['test/mailers/user_mailer_test.rb', 'app/mailers/user_mailer.rb', true, false],
      ['test/policies/invoice_policy_test.rb', 'app/policies/invoice_policy.rb', true, false],
    ]);
  });

  it('keeps nested namespaces: spec/models/billing/invoice_spec.rb -> app/models/billing/invoice.rb only', () => {
    expect(
      links(
        ['app/models/billing/invoice.rb', 'app/models/invoice.rb', 'app/models/shop/invoice.rb', 'app/models/shop/billing/invoice.rb', 'spec/models/billing/invoice_spec.rb', 'test/models/shop/invoice_test.rb'],
        [''],
      ),
    ).toEqual([
      ['spec/models/billing/invoice_spec.rb', 'app/models/billing/invoice.rb', true, false],
      ['test/models/shop/invoice_test.rb', 'app/models/shop/invoice.rb', true, false],
    ]);
  });
});

describe('Rails test mapping · request specs and integration tests to controllers', () => {
  it('spec/requests/x_spec.rb and test/integration/x_test.rb map to app/controllers/x_controller.rb, namespaces kept', () => {
    expect(
      links(
        [
          'app/controllers/users_controller.rb',
          'app/controllers/api/v1/orders_controller.rb',
          'app/models/user.rb',
          'spec/requests/users_spec.rb',
          'spec/requests/api/v1/orders_spec.rb',
          'test/integration/users_test.rb',
        ],
        [''],
      ),
    ).toEqual([
      ['spec/requests/api/v1/orders_spec.rb', 'app/controllers/api/v1/orders_controller.rb', true, false],
      ['spec/requests/users_spec.rb', 'app/controllers/users_controller.rb', true, false],
      ['test/integration/users_test.rb', 'app/controllers/users_controller.rb', true, false],
    ]);
  });
});

describe('Rails test mapping · app roots', () => {
  it('maps relative to each detected app root in a monorepo, never across apps', () => {
    expect(
      links(
        [
          'apps/shop/app/models/order.rb',
          'apps/shop/app/controllers/orders_controller.rb',
          'apps/admin/app/models/order.rb',
          'apps/shop/spec/models/order_spec.rb',
          'apps/shop/spec/requests/orders_spec.rb',
          'apps/admin/test/models/order_test.rb',
        ],
        ['apps/admin', 'apps/shop'],
      ),
    ).toEqual([
      ['apps/admin/test/models/order_test.rb', 'apps/admin/app/models/order.rb', true, false],
      ['apps/shop/spec/models/order_spec.rb', 'apps/shop/app/models/order.rb', true, false],
      ['apps/shop/spec/requests/orders_spec.rb', 'apps/shop/app/controllers/orders_controller.rb', true, false],
    ]);
  });

  it('request specs do not map to controllers outside a detected Rails app', () => {
    expect(links(['app/controllers/users_controller.rb', 'spec/requests/users_spec.rb'], [])).toEqual([]);
  });

  it('a non-matching Rails test falls back to the generic rules, and one with no subject maps to nothing', () => {
    const paths = [
      'app/models/user.rb',
      'lib/acme/tax.rb',
      'spec/lib/acme/tax_spec.rb',
      'spec/requests/widgets_spec.rb',
      'spec/models/ghost_spec.rb',
      'spec/rails_helper.rb',
    ];
    expect(links(paths, [''])).toEqual([['spec/lib/acme/tax_spec.rb', 'lib/acme/tax.rb', true, false]]);
    const hasTest = mapTestsToSources({ files: paths.map(rb), railsAppRoots: [''] });
    expect(hasTest.get('app/models/user.rb')).toBe(0);
    expect(hasTest.get('lib/acme/tax.rb')).toBe(1);
  });

  it('mapTestsToSources sets has_test from the Rails links', () => {
    const files = ['app/controllers/users_controller.rb', 'app/jobs/sync_job.rb', 'spec/requests/users_spec.rb'].map(rb);
    const hasTest = mapTestsToSources({ files, railsAppRoots: [''] });
    expect(hasTest.get('app/controllers/users_controller.rb')).toBe(1);
    expect(hasTest.get('app/jobs/sync_job.rb')).toBe(0);
  });
});
