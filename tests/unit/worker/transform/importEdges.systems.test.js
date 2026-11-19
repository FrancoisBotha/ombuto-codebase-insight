// Import resolution for Java, C#, Go and Rust (MODST-002, FR-035). Each block
// is a small fixture repo held in memory (path → content) run through the
// language-neutral core with the registered resolvers, and asserts the exact
// metric_import_edge rows and the resolved / unresolved counts. Externals
// (JDK, NuGet / BCL, Go stdlib and third-party modules, std / crates.io)
// produce no edge and are not counted.
import { describe, it, expect } from 'vitest';
import { resolveImportEdges } from '../../../../src/worker/transform/importEdges.js';
import { IMPORT_RESOLVERS } from '../../../../src/worker/transform/imports/index.js';

const LANGUAGE = { java: 'java', cs: 'c_sharp', go: 'go', rs: 'rust' };

/**
 * `files` maps path → content; `imports` lists [fromPath, specifier, kind, names?].
 */
function resolve(files, imports) {
  return resolveImportEdges({
    paths: Object.keys(files),
    imports: imports.map(([path, specifier, kind, importedNames = null]) => ({
      path,
      language: LANGUAGE[path.split('.').pop()] ?? null,
      specifier,
      kind,
      importedNames,
    })),
    readText: (p) => (Object.prototype.hasOwnProperty.call(files, p) ? files[p] : null),
  });
}

const edgesOf = (result) => result.edges.map((e) => [e.fromPath, e.toPath, e.importCount]);

describe('resolver registry', () => {
  it('registers resolvers for java, c_sharp, go and rust', () => {
    for (const lang of ['java', 'c_sharp', 'go', 'rust']) {
      expect(typeof IMPORT_RESOLVERS[lang]?.createContext).toBe('function');
      expect(typeof IMPORT_RESOLVERS[lang]?.resolve).toBe('function');
    }
  });
});

describe('Java resolution', () => {
  const files = {
    // Maven layout: source root src/main/java (and src/test/java).
    'app/src/main/java/com/acme/app/Main.java': 'package com.acme.app;\n',
    'app/src/main/java/com/acme/app/Service.java': 'package com.acme.app;\n',
    'app/src/main/java/com/acme/model/User.java': 'package com.acme.model;\n',
    'app/src/main/java/com/acme/model/Order.java': '/* header */\npackage com.acme.model;\n',
    'app/src/main/java/com/acme/util/Strings.java': 'package com.acme.util;\n',
    'app/src/test/java/com/acme/app/MainTest.java': 'package com.acme.app;\n',
    // Non-standard layout: root implied by the package declaration (lib/ + com/acme/lib).
    'lib/com/acme/lib/Lib.java': 'package com.acme.lib;\n',
    'README.md': '',
  };
  const result = resolve(files, [
    ['app/src/main/java/com/acme/app/Main.java', 'com.acme.app.Service', 'static'], // cycle Main → Service
    ['app/src/main/java/com/acme/app/Service.java', 'com.acme.app.Main', 'static'], // cycle Service → Main
    ['app/src/main/java/com/acme/app/Main.java', 'com.acme.model.*', 'static'], // wildcard → package folder
    ['app/src/main/java/com/acme/app/Main.java', 'com.acme.util.Strings', 'static', ['trim']], // static import
    ['app/src/main/java/com/acme/app/Main.java', 'com.acme.model.User.Role', 'static'], // nested class → User.java
    ['app/src/main/java/com/acme/app/Main.java', 'com.acme.lib.Lib', 'static'], // implied root lib/
    ['app/src/main/java/com/acme/app/Main.java', 'java.util.List', 'static'], // JDK: external
    ['app/src/main/java/com/acme/app/Main.java', 'java.util.*', 'static'], // JDK wildcard: external
    ['app/src/main/java/com/acme/app/Main.java', 'org.junit.Test', 'static'], // library: external
    ['app/src/main/java/com/acme/app/Main.java', 'com.acme.missing.Gone', 'static'], // in-repo prefix, no file: unresolved
    ['app/src/test/java/com/acme/app/MainTest.java', 'com.acme.app.Main', 'static'], // test root → main root
  ]);

  it('maps package.Class to files under detected source roots, wildcards to the package folder, including a cycle', () => {
    expect(edgesOf(result)).toEqual([
      ['app/src/main/java/com/acme/app/Main.java', 'app/src/main/java/com/acme/app/Service.java', 1],
      ['app/src/main/java/com/acme/app/Main.java', 'app/src/main/java/com/acme/model/Order.java', 1],
      ['app/src/main/java/com/acme/app/Main.java', 'app/src/main/java/com/acme/model/User.java', 2],
      ['app/src/main/java/com/acme/app/Main.java', 'app/src/main/java/com/acme/util/Strings.java', 1],
      ['app/src/main/java/com/acme/app/Main.java', 'lib/com/acme/lib/Lib.java', 1],
      ['app/src/main/java/com/acme/app/Service.java', 'app/src/main/java/com/acme/app/Main.java', 1],
      ['app/src/test/java/com/acme/app/MainTest.java', 'app/src/main/java/com/acme/app/Main.java', 1],
    ]);
  });

  it('does not store or count JDK and library imports; counts in-repo misses as unresolved', () => {
    expect(result.stats).toEqual({ resolved: 7, unresolved: 1 });
  });
});

describe('C# resolution', () => {
  const files = {
    'src/Acme.Core/Services/BillingService.cs': 'namespace Acme.Core.Services;\npublic class BillingService {}\n',
    'src/Acme.Core/Services/Invoice.cs': 'namespace Acme.Core.Services\n{\n    public class Invoice {}\n}\n',
    'src/Acme.Core/Models/User.cs': 'namespace Acme.Core.Models;\npublic class User {}\n',
    'src/Acme.Core/Models/Order.cs': 'namespace Acme.Core.Models;\npublic class Order {}\n',
    'src/Acme.Web/Program.cs': 'namespace Acme.Web;\n',
    // Declares a namespace whose name matches no folder: not guessed.
    'src/Acme.Web/Misc/Stuff.cs': 'namespace Acme.Elsewhere;\npublic class Stuff {}\n',
  };
  const result = resolve(files, [
    ['src/Acme.Core/Services/BillingService.cs', 'Acme.Core.Models', 'using'], // cycle Services → Models
    ['src/Acme.Core/Models/User.cs', 'Acme.Core.Services', 'using'], // cycle Models → Services
    ['src/Acme.Web/Program.cs', 'Acme.Core.Models.User', 'using'], // alias / using static: type file in the folder
    ['src/Acme.Web/Program.cs', 'Acme.Core.Services.Helpers', 'using'], // type with no own file: whole namespace folder
    ['src/Acme.Web/Program.cs', 'Acme.Elsewhere', 'using'], // namespace not matching its folder: unresolved
    ['src/Acme.Web/Program.cs', 'System', 'using'], // BCL: external
    ['src/Acme.Web/Program.cs', 'System.Collections.Generic.List', 'using'], // BCL alias: external
    ['src/Acme.Web/Program.cs', 'Newtonsoft.Json', 'using'], // NuGet: external
  ]);

  it('maps namespaces to folders by namespace-suffix convention, including a cycle', () => {
    expect(edgesOf(result)).toEqual([
      ['src/Acme.Core/Models/User.cs', 'src/Acme.Core/Services/BillingService.cs', 1],
      ['src/Acme.Core/Models/User.cs', 'src/Acme.Core/Services/Invoice.cs', 1],
      ['src/Acme.Core/Services/BillingService.cs', 'src/Acme.Core/Models/Order.cs', 1],
      ['src/Acme.Core/Services/BillingService.cs', 'src/Acme.Core/Models/User.cs', 1],
      ['src/Acme.Web/Program.cs', 'src/Acme.Core/Models/User.cs', 1],
      ['src/Acme.Web/Program.cs', 'src/Acme.Core/Services/BillingService.cs', 1],
      ['src/Acme.Web/Program.cs', 'src/Acme.Core/Services/Invoice.cs', 1],
    ]);
  });

  it('counts namespaces that do not match folders as unresolved and stores no externals', () => {
    expect(result.stats).toEqual({ resolved: 4, unresolved: 1 });
  });
});

describe('Go resolution', () => {
  const files = {
    'go.mod': 'module example.com/shop\n\ngo 1.22\n\nrequire github.com/google/uuid v1.6.0\n',
    'main.go': '',
    'internal/cart/cart.go': '',
    'internal/cart/item.go': '',
    'internal/cart/cart_test.go': '',
    'internal/pricing/pricing.go': '',
    // A second module in the same repo.
    'tools/go.mod': 'module "example.com/shop/tools"\n',
    'tools/gen/gen.go': '',
  };
  const result = resolve(files, [
    ['main.go', 'example.com/shop/internal/cart', 'static'],
    ['main.go', 'fmt', 'static'], // stdlib: external
    ['main.go', 'github.com/google/uuid', 'static'], // third-party module: external
    ['main.go', 'example.com/shop/tools/gen', 'static'], // longest module path wins → tools/gen
    ['internal/cart/cart.go', 'example.com/shop/internal/pricing', 'static'], // cycle cart → pricing
    ['internal/pricing/pricing.go', 'example.com/shop/internal/cart', 'static'], // cycle pricing → cart
    ['internal/pricing/pricing.go', 'example.com/shop/internal/gone', 'static'], // module-prefixed, no folder: unresolved
  ]);

  it('maps module-path-prefixed imports to the package folder files (not _test.go), including a cycle', () => {
    expect(edgesOf(result)).toEqual([
      ['internal/cart/cart.go', 'internal/pricing/pricing.go', 1],
      ['internal/pricing/pricing.go', 'internal/cart/cart.go', 1],
      ['internal/pricing/pricing.go', 'internal/cart/item.go', 1],
      ['main.go', 'internal/cart/cart.go', 1],
      ['main.go', 'internal/cart/item.go', 1],
      ['main.go', 'tools/gen/gen.go', 1],
    ]);
  });

  it('does not store stdlib or third-party imports; counts module-prefixed misses as unresolved', () => {
    expect(result.stats).toEqual({ resolved: 4, unresolved: 1 });
  });

  it('treats every import as external when there is no go.mod', () => {
    const r = resolve({ 'a/a.go': '', 'b/b.go': '' }, [['a/a.go', 'b', 'static']]);
    expect(r).toEqual({ edges: [], resolutions: [], stats: { resolved: 0, unresolved: 0 } });
  });
});

describe('Rust resolution', () => {
  const files = {
    'Cargo.toml': '[package]\nname = "shop"\n',
    'src/lib.rs': '',
    'src/main.rs': '',
    'src/cart.rs': '',
    'src/cart/item.rs': '',
    'src/pricing/mod.rs': '',
    'src/pricing/rules.rs': '',
    'src/util.rs': '',
  };
  const result = resolve(files, [
    ['src/lib.rs', 'cart', 'mod'], // foo.rs
    ['src/lib.rs', 'pricing', 'mod'], // foo/mod.rs
    ['src/lib.rs', 'util', 'mod'],
    ['src/lib.rs', 'missing', 'mod'], // no file: unresolved
    ['src/cart.rs', 'item', 'mod'], // non-mod.rs file: child lives in src/cart/
    ['src/pricing/mod.rs', 'rules', 'mod'], // mod.rs: child lives beside it
    ['src/cart.rs', 'crate::pricing::Price', 'use'], // cycle cart → pricing
    ['src/pricing/mod.rs', 'crate::cart', 'use'], // cycle pricing → cart
    ['src/pricing/rules.rs', 'super::Price', 'use'], // super from rules.rs → pricing/mod.rs
    ['src/pricing/rules.rs', 'super::super::util::*', 'use'], // two levels up → util.rs
    ['src/cart/item.rs', 'super::super::pricing::rules::apply', 'use'],
    ['src/cart/item.rs', 'self::Inner', 'use'], // the file itself: no edge
    ['src/cart.rs', 'self::item::Item', 'use'],
    ['src/cart.rs', 'item::Item', 'use'], // 2018 relative path to a child module
    ['src/main.rs', 'crate::util', 'use'], // binary crate root
    ['src/lib.rs', 'crate::nowhere::X', 'use'], // crate:: path with no module: resolves to the crate root (lib.rs itself)
    ['src/lib.rs', 'std::collections::HashMap', 'use'], // std: external
    ['src/lib.rs', 'serde::Serialize', 'use'], // crates.io: external
    ['src/lib.rs', 'serde', 'extern_crate'], // extern crate: external
    ['src/lib.rs', '::serde::de', 'use'], // absolute crate path: external
    ['src/util.rs', 'super::super::Nope', 'use'], // climbs above the crate: unresolved
  ]);

  it('resolves mod declarations and crate::, self::, super:: paths, including a cycle', () => {
    expect(edgesOf(result)).toEqual([
      ['src/cart.rs', 'src/cart/item.rs', 3],
      ['src/cart.rs', 'src/pricing/mod.rs', 1],
      ['src/cart/item.rs', 'src/pricing/rules.rs', 1],
      ['src/lib.rs', 'src/cart.rs', 1],
      ['src/lib.rs', 'src/pricing/mod.rs', 1],
      ['src/lib.rs', 'src/util.rs', 1],
      ['src/main.rs', 'src/util.rs', 1],
      ['src/pricing/mod.rs', 'src/cart.rs', 1],
      ['src/pricing/mod.rs', 'src/pricing/rules.rs', 1],
      ['src/pricing/rules.rs', 'src/pricing/mod.rs', 1],
      ['src/pricing/rules.rs', 'src/util.rs', 1],
    ]);
  });

  it('does not store std, crates.io or extern crate imports; counts in-crate misses as unresolved', () => {
    // Resolved: 15 (incl. self::Inner and crate::nowhere, whose only target is the importing file).
    // Unresolved: mod missing, super::super::Nope.
    expect(result.stats).toEqual({ resolved: 15, unresolved: 2 });
  });
});
