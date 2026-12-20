use tree_sitter::Parser;

use super::super::Dialect;
use super::{FunctionMetric, Measure, measure};

fn measured(dialect: Dialect, source: &str) -> Measure {
    let mut parser = Parser::new();
    assert!(parser.set_language(&dialect.language()).is_ok());
    let Some(tree) = parser.parse(source, None) else {
        return Measure::default();
    };
    measure(tree.root_node(), source, dialect)
}

fn function(name: &str, line: u32, value: u32) -> Option<FunctionMetric> {
    Some(FunctionMetric {
        name: name.to_string(),
        line,
        value,
    })
}

#[test]
fn python_counts_code_lines_without_comments_and_docstrings() {
    let source = r#""""Module docstring.

Second paragraph.
"""
# comment

import os

TEXT = """first

last"""


class Service:
    """Class docstring."""

    def run(self, items):  # trailing comment
        # before the docstring
        """Method
        docstring."""
        for item in items:
            if item:
                os.remove(item)
"#;
    let result = measured(Dialect::Python, source);
    // import, 3 lines of TEXT, class, def, for, if, remove
    assert_eq!(result.code_lines, 9);
    assert_eq!(result.longest, function("run", 17, 4));
    // for +1, nested if +2
    assert_eq!(result.most_complex, function("run", 17, 3));
}

#[test]
fn python_scores_branches_boolean_runs_and_nested_lambdas() {
    let source = r#"def pick(a, b, c):
    if a and b and c:
        return 1
    elif a or (b and c):
        return 2
    else:
        while a:
            a -= 1
    try:
        match b:
            case 1:
                pass
    except ValueError:
        return 3 if c else 4


key = lambda x: x if x else 0
"#;
    let result = measured(Dialect::Python, source);
    assert_eq!(result.code_lines, 15);
    assert_eq!(result.longest, function("pick", 1, 14));
    // if 1, and 1, elif 1, or 1, and 1, else 1, while 2, match 1, except 1, ternary 2
    assert_eq!(result.most_complex, function("pick", 1, 12));

    let lambda = measured(Dialect::Python, "key = lambda x: x if x else 0\n");
    assert_eq!(lambda.longest, function("key", 1, 1));
    assert_eq!(lambda.most_complex, function("key", 1, 1));
}

#[test]
fn file_without_named_functions_has_no_function_metrics() {
    let result = measured(
        Dialect::TypeScript,
        "// header\nexport const sizes = [1, 2].map((n) => (n ? n : 0));\n",
    );
    assert_eq!(
        result,
        Measure {
            code_lines: 1,
            longest: None,
            most_complex: None,
        }
    );
    assert_eq!(measured(Dialect::Python, ""), Measure::default());
}

#[test]
fn typescript_scores_else_if_chains_without_nesting() {
    let source = r#"function grade(n: number) {
  if (n > 90) {
    return "a";
  } else if (n > 80) {
    return "b";
  } else if (n > 70) {
    return n > 75 ? "c+" : "c";
  } else {
    for (const x of [n]) {
      if (x) return "d";
    }
  }
  return "e";
}
"#;
    let result = measured(Dialect::TypeScript, source);
    assert_eq!(result.code_lines, 14);
    // if 1, else if 1, else if 1, ternary 2, else 1, for 2, nested if 3
    assert_eq!(result.most_complex, function("grade", 1, 11));
}

#[test]
fn typescript_names_methods_and_bound_lambdas() {
    let source = r#"class Store {
  private items: string[] = [];

  constructor(private readonly id: string) {}

  load = async () => {
    try {
      await fetch(this.id);
    } catch {
      return;
    }
  };
}

interface Shape {
  area(): number;
}

export const find = (items: string[]) =>
  items.filter((item) => {
    if (item && item.length > 0 && item !== "x") return true;
    return item ?? false;
  });
"#;
    let result = measured(Dialect::TypeScript, source);
    assert_eq!(result.longest, function("load", 6, 7));
    // in the anonymous lambda of `find`: if at level 1 = 2, one `&&` run = 1
    assert_eq!(result.most_complex, function("find", 19, 3));
}

#[test]
fn javascript_counts_labels_switch_do_and_nested_functions() {
    let source = r#"/* block
   comment */
function outer(rows) {
  const text = `one

two`;
  function inner(row) {
    if (row) return text;
  }
  loop: for (const row of rows) {
    switch (row) {
      case 1:
        continue loop;
      default:
        break;
    }
    do {} while (inner(row) || row);
  }
}
"#;
    let result = measured(Dialect::JavaScript, source);
    assert_eq!(result.code_lines, 17);
    assert_eq!(result.longest, function("outer", 3, 17));
    // nested if 2, for 1, switch 2, continue label 1, do 2, `||` 1
    assert_eq!(result.most_complex, function("outer", 3, 9));
}

#[test]
fn tsx_reads_components_and_object_functions() {
    let source = r#"export function List({ items }: Props) {
  return (
    <ul>
      {/* comment */}
      {items.length > 0 && items.map((item) => <li key={item}>{item ? item : "-"}</li>)}
    </ul>
  );
}

const actions = {
  open: function () {},
};
"#;
    let result = measured(Dialect::Tsx, source);
    // the braces around the JSX comment are tokens, so its line is code
    assert_eq!(result.code_lines, 11);
    assert_eq!(result.longest, function("List", 1, 8));
    // `&&` 1, ternary in the lambda 2
    assert_eq!(result.most_complex, function("List", 1, 3));
    let object = measured(Dialect::Tsx, "const a = {\n  open: () => {},\n};\n");
    assert_eq!(object.longest, function("open", 2, 1));
}

#[test]
fn csharp_names_members_and_skips_bodiless_declarations() {
    let source = r#"using System;

/// <summary>Docs.</summary>
public abstract class Repo
{
    public abstract void Save();

    public Repo() { }

    [Obsolete]
    public int Count
    {
        get
        {
            if (true) return 1;
        }
        set;
    }

    public string Name => flag ? "a" : "b";

    public void Walk(int[] xs)
    {
        Func<int, bool> even = x => x % 2 == 0 && x > 0;
        foreach (var x in xs)
        {
            if (x > 0)
            {
            }
            else if (x < 0 || x == -1)
            {
                goto end;
            }
            else
            {
                var y = x switch { 1 => 2, _ => 3 };
            }
        }
    end:;
    }
}
"#;
    let result = measured(Dialect::CSharp, source);
    assert_eq!(result.longest, function("Walk", 22, 19));
    // `&&` 1, foreach 1, if 2, else if 1, `||` 1, goto 1, else 1, switch 3
    assert_eq!(result.most_complex, function("Walk", 22, 11));
    let property = measured(
        Dialect::CSharp,
        "class A\n{\n    public string Name => flag ? \"a\" : \"b\";\n}\n",
    );
    assert_eq!(property.most_complex, function("Name", 3, 1));
    let accessor = measured(
        Dialect::CSharp,
        "class A\n{\n    int Count\n    {\n        get { return 1; }\n    }\n}\n",
    );
    assert_eq!(accessor.longest, function("Count", 5, 1));
}

#[test]
fn rust_scores_match_loops_let_chains_and_closures() {
    let source = r#"//! Module docs.

/// Function docs.
#[inline]
fn scan(items: &[Option<u32>]) -> u32 {
    let Some(first) = items.first() else {
        return 0;
    };
    'outer: for item in items {
        match item {
            Some(value) if *value > 1 => {
                if let Some(next) = item && *next > 2 {
                    continue 'outer;
                } else if *value == 0 {
                    break;
                } else {
                    loop {}
                }
            }
            _ => {}
        }
    }
    let double = |x: u32| if x > 0 { x * 2 } else { 0 };
    while false {}
    0
}
"#;
    let result = measured(Dialect::Rust, source);
    assert_eq!(result.code_lines, 23);
    assert_eq!(result.longest, function("scan", 5, 22));
    // let-else 1, for 1, match 2, if 3, `&&` 1, label 1, else if 1, else 1, loop 4,
    // closure: if 2, else 1; while 1
    assert_eq!(result.most_complex, function("scan", 5, 19));
    let closure = measured(Dialect::Rust, "const F: fn() = || {\n    if true {}\n};\n");
    assert_eq!(closure.most_complex, function("F", 1, 1));
}

#[test]
fn go_names_functions_methods_and_bound_literals() {
    let source = r#"package main

// Run runs.
func (s *Server) Run(ch chan int) {
	for i := 0; i < 10 && s.ok; i++ {
		select {
		case <-ch:
			break
		}
	}
	if x := 1; x > 0 {
	} else if x < 0 {
		goto done
	} else {
		switch x {
		}
	}
done:
}

var first, second = func() {}, func() {
	switch v := any(1).(type) {
	}
}
"#;
    let result = measured(Dialect::Go, source);
    assert_eq!(result.longest, function("Run", 4, 16));
    // for 1, `&&` 1, select 2, if 1, else if 1, goto 1, else 1, switch 2
    assert_eq!(result.most_complex, function("Run", 4, 10));
    let literal = measured(
        Dialect::Go,
        "package p\n\nfunc f() {\n\ta, b := 1, func() {\n\t\tif true {\n\t\t}\n\t}\n}\n",
    );
    assert_eq!(literal.longest, function("f", 3, 6));
    let bound = measured(
        Dialect::Go,
        "package p\n\nvar first, second = 1, func() {\n\tif true {\n\t}\n}\n",
    );
    assert_eq!(bound.most_complex, function("second", 3, 1));
}

#[test]
fn broken_file_keeps_what_the_parser_recognises() {
    let source = "function ok(a) {\n  if (a) {}\n}\n\nfunction broken( {\n  ???\n";
    let result = measured(Dialect::TypeScript, source);
    assert_eq!(result.code_lines, 5);
    assert_eq!(result.most_complex, function("ok", 1, 1));
}

#[test]
fn deep_nesting_does_not_overflow_the_stack() {
    const DEPTH: u32 = 20_000;
    let depth = DEPTH as usize;
    let source = format!(
        "function deep(a) {{\n{}{}\n}}\n",
        "if (a) {".repeat(depth),
        "}".repeat(depth)
    );
    let result = measured(Dialect::JavaScript, &source);
    assert_eq!(result.code_lines, 3);
    // 1 + 2 + ... + DEPTH
    assert_eq!(
        result.most_complex,
        function("deep", 1, DEPTH * (DEPTH + 1) / 2)
    );

    let functions = format!("{}{}", "function f(){".repeat(depth), "}".repeat(depth));
    assert_eq!(
        measured(Dialect::JavaScript, &functions).longest,
        function("f", 1, 1)
    );
}
