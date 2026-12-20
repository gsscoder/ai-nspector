//! Size and complexity of one parsed file.
//!
//! The walk uses an explicit stack and never asks a node for its parent: hostile
//! source can nest very deep, so each step passes down what the children need.

#[cfg(test)]
mod tests;

use serde::Serialize;
use tree_sitter::{Node, TreeCursor};

use super::{Dialect, node_text};

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Measure {
    /// Lines with at least one token that is not a comment.
    pub code_lines: u32,
    /// `None` for a file without named functions.
    pub longest: Option<FunctionMetric>,
    pub most_complex: Option<FunctionMetric>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FunctionMetric {
    pub name: String,
    /// 1-based line of the declaration.
    pub line: u32,
    /// Code lines or cognitive complexity.
    pub value: u32,
}

/// Node kinds of one grammar, as listed in its `node-types.json`.
struct Kinds {
    /// Functions that carry their own name.
    declarations: &'static [&'static str],
    /// Functions that get a name only from what they are assigned to.
    lambdas: &'static [&'static str],
    /// Branches and loops: they cost more the deeper they are.
    structural: &'static [&'static str],
    /// Cost 1 wherever they are.
    flat: &'static [&'static str],
    /// Cost 1 only with a label.
    labelled_jumps: &'static [&'static str],
}

const PYTHON: Kinds = Kinds {
    declarations: &["function_definition"],
    lambdas: &["lambda"],
    structural: &[
        "if_statement",
        "for_statement",
        "while_statement",
        "except_clause",
        "match_statement",
        "conditional_expression",
    ],
    flat: &["elif_clause", "else_clause"],
    labelled_jumps: &[],
};

/// TypeScript, TSX and JavaScript.
const SCRIPT: Kinds = Kinds {
    declarations: &[
        "function_declaration",
        "generator_function_declaration",
        "method_definition",
    ],
    lambdas: &[
        "arrow_function",
        "function_expression",
        "generator_function",
    ],
    structural: &[
        "if_statement",
        "for_statement",
        "for_in_statement",
        "while_statement",
        "do_statement",
        "catch_clause",
        "switch_statement",
        "ternary_expression",
    ],
    flat: &["else_clause"],
    labelled_jumps: &["break_statement", "continue_statement"],
};

const CSHARP: Kinds = Kinds {
    declarations: &[
        "method_declaration",
        "constructor_declaration",
        "destructor_declaration",
        "local_function_statement",
        "operator_declaration",
        "conversion_operator_declaration",
        "accessor_declaration",
        "property_declaration",
        "indexer_declaration",
    ],
    lambdas: &["lambda_expression", "anonymous_method_expression"],
    structural: &[
        "if_statement",
        "for_statement",
        "foreach_statement",
        "while_statement",
        "do_statement",
        "catch_clause",
        "switch_statement",
        "switch_expression",
        "conditional_expression",
    ],
    flat: &["goto_statement"],
    labelled_jumps: &[],
};

const RUST: Kinds = Kinds {
    declarations: &["function_item"],
    lambdas: &["closure_expression"],
    structural: &[
        "if_expression",
        "for_expression",
        "while_expression",
        "loop_expression",
        "match_expression",
    ],
    flat: &["else_clause"],
    labelled_jumps: &["break_expression", "continue_expression"],
};

const GO: Kinds = Kinds {
    declarations: &["function_declaration", "method_declaration"],
    lambdas: &["func_literal"],
    structural: &[
        "if_statement",
        "for_statement",
        "expression_switch_statement",
        "type_switch_statement",
        "select_statement",
    ],
    flat: &["goto_statement"],
    labelled_jumps: &["break_statement", "continue_statement"],
};

impl Kinds {
    fn of(dialect: Dialect) -> &'static Self {
        match dialect {
            Dialect::Python => &PYTHON,
            Dialect::TypeScript | Dialect::Tsx | Dialect::JavaScript => &SCRIPT,
            Dialect::CSharp => &CSHARP,
            Dialect::Rust => &RUST,
            Dialect::Go => &GO,
        }
    }
}

const COMMENTS: [&str; 4] = ["comment", "line_comment", "block_comment", "html_comment"];

/// Their text can hold lines that no child node covers.
const STRINGS: [&str; 7] = [
    "string",
    "template_string",
    "string_literal",
    "raw_string_literal",
    "verbatim_string_literal",
    "interpolated_string_expression",
    "interpreted_string_literal",
];

/// Fields of a branch or loop that are not its body, so they do not nest.
const HEADER_FIELDS: [&str; 8] = [
    "condition",
    "initializer",
    "update",
    "increment",
    "value",
    "left",
    "right",
    "subject",
];

/// What a node is because of the place it has in its parent.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Role {
    Plain,
    /// The module or the body of a class or function in Python: it can open with a docstring.
    DocumentedBody,
    Docstring,
    /// The `else` branch of a grammar without an `else_clause` node (C#, Go).
    ElseBranch,
    /// The `if` of an `else if`: the `else` already counted, and it does not nest.
    ElseIf,
}

impl Role {
    /// An `if` in one of these places is an `else if`; other structural kinds never are.
    fn follows_else(self) -> bool {
        matches!(self, Self::ElseIf | Self::ElseBranch)
    }
}

#[derive(Clone, Copy)]
struct Step<'tree> {
    node: Node<'tree>,
    role: Role,
    /// Nesting level of the node.
    level: u32,
    inside_function: bool,
    /// Index of the innermost named function that holds the node.
    owner: Option<usize>,
    /// Operator of the boolean run that the node continues.
    boolean_run: Option<&'static str>,
    /// The name that a lambda in this place gets.
    binding: Option<Node<'tree>>,
}

/// Complexity increments, kept apart from the level of the function that receives them.
#[derive(Default, Clone, Copy)]
struct Score {
    flat: u64,
    structural: u64,
    /// Sum of the nesting levels of the structural increments.
    levels: u64,
}

impl Score {
    fn add(&mut self, other: Self) {
        self.flat = self.flat.saturating_add(other.flat);
        self.structural = self.structural.saturating_add(other.structural);
        self.levels = self.levels.saturating_add(other.levels);
    }

    fn value_from(self, base_level: u32) -> u64 {
        let base = self.structural.saturating_mul(u64::from(base_level));
        self.flat
            .saturating_add(self.structural)
            .saturating_add(self.levels.saturating_sub(base))
    }
}

struct Function {
    name: String,
    /// 0-based row of the name.
    name_row: usize,
    first_row: usize,
    last_row: usize,
    base_level: u32,
    outer: Option<usize>,
    score: Score,
}

pub(super) fn measure(root: Node, source: &str, dialect: Dialect) -> Measure {
    let mut walk = Walk {
        source,
        dialect,
        kinds: Kinds::of(dialect),
        code_rows: Vec::new(),
        functions: Vec::new(),
    };
    walk.run(root);
    walk.into_measure()
}

struct Walk<'source> {
    source: &'source str,
    dialect: Dialect,
    kinds: &'static Kinds,
    /// Ascending and unique.
    code_rows: Vec<usize>,
    /// In document order, so an outer function comes before its inner ones.
    functions: Vec<Function>,
}

impl Walk<'_> {
    /// Visits the tree in document order.
    fn run(&mut self, root: Node) {
        let mut cursor = root.walk();
        let mut pending = vec![Step {
            node: root,
            role: match self.dialect {
                Dialect::Python => Role::DocumentedBody,
                _ => Role::Plain,
            },
            level: 0,
            inside_function: false,
            owner: None,
            boolean_run: None,
            binding: None,
        }];
        while let Some(step) = pending.pop() {
            if step.role == Role::Docstring || COMMENTS.contains(&step.node.kind()) {
                continue;
            }
            self.mark_code(step.node);
            let inner = self.visit(step);
            let first_child = pending.len();
            self.push_children(&mut cursor, step, inner, &mut pending);
            if let Some(children) = pending.get_mut(first_child..) {
                children.reverse();
            }
        }
    }

    /// Relies on calls in document order: rows before the last marked one are settled.
    fn mark_code(&mut self, node: Node) {
        let is_token = node.child_count() == 0 && !node_text(node, self.source).trim().is_empty();
        if !is_token && !STRINGS.contains(&node.kind()) {
            return;
        }
        let (first, last) = rows(node);
        let unmarked = self.code_rows.last().map_or(0, |row| row + 1);
        self.code_rows.extend(first.max(unmarked)..=last);
    }

    /// Scores the node and returns the state that its children start from.
    fn visit<'tree>(&mut self, step: Step<'tree>) -> Step<'tree> {
        let node = step.node;
        let mut inner = Step {
            role: Role::Plain,
            boolean_run: None,
            binding: None,
            ..step
        };
        if !node.is_named() {
            return inner;
        }
        let mut score = self.branch_score(step);
        if let Some(operator) = boolean_operator(node) {
            if step.boolean_run != Some(operator) {
                score.flat += 1;
            }
            inner.boolean_run = Some(operator);
        } else if node.kind() == "parenthesized_expression" {
            inner.boolean_run = step.boolean_run;
        }
        if let Some(function) = step.owner.and_then(|owner| self.functions.get_mut(owner)) {
            function.score.add(score);
        }
        self.enter_function(step, &mut inner);
        inner
    }

    /// The increment of a branch, loop or jump.
    fn branch_score(&self, step: Step) -> Score {
        let node = step.node;
        let kind = node.kind();
        let mut score = Score::default();
        if self.kinds.structural.contains(&kind) && !step.role.follows_else() {
            score.structural = 1;
            score.levels = u64::from(step.level);
        }
        let labelled = || {
            let mut cursor = node.walk();
            node.named_children(&mut cursor).any(|child| {
                matches!(
                    child.kind(),
                    "label" | "label_name" | "statement_identifier"
                )
            })
        };
        if self.kinds.flat.contains(&kind)
            || step.role == Role::ElseBranch
            || (self.kinds.labelled_jumps.contains(&kind) && labelled())
            // Rust `let ... else`
            || (kind == "let_declaration" && node.child_by_field_name("alternative").is_some())
        {
            score.flat += 1;
        }
        score
    }

    /// Raises the level inside a function, and records a named one as the owner of what it holds.
    fn enter_function<'tree>(&mut self, step: Step<'tree>, inner: &mut Step<'tree>) {
        let node = step.node;
        let kind = node.kind();
        let is_declaration = self.kinds.declarations.contains(&kind) && has_body(node);
        if is_declaration || self.kinds.lambdas.contains(&kind) {
            if step.inside_function {
                inner.level += 1;
            }
            inner.inside_function = true;
            if let Some((name, name_row)) = self.name_of(node, step.binding) {
                let (_, last_row) = rows(node);
                self.functions.push(Function {
                    name,
                    name_row,
                    first_row: declaration_row(node),
                    last_row,
                    base_level: inner.level,
                    outer: step.owner,
                    score: Score::default(),
                });
                inner.owner = Some(self.functions.len() - 1);
            }
        }
    }

    /// Name and 0-based row of a function; `None` for an anonymous one.
    fn name_of(&self, node: Node, binding: Option<Node>) -> Option<(String, usize)> {
        let text = |node: Node| node_text(node, self.source);
        let field = |name: &str| node.child_by_field_name(name);
        let own = field("name");
        let (name, at) = match node.kind() {
            "operator_declaration" => {
                let operator = field("operator")?;
                (format!("operator {}", text(operator)), operator)
            }
            "conversion_operator_declaration" => {
                let target = field("type")?;
                (format!("operator {}", text(target)), target)
            }
            "destructor_declaration" => (format!("~{}", text(own?)), own?),
            "indexer_declaration" => ("this".to_string(), node),
            // an accessor is known by its property, not by `get` or `set`
            "accessor_declaration" => {
                let name = binding.map_or("this", text);
                (name.to_string(), node)
            }
            kind => {
                let at = if self.kinds.lambdas.contains(&kind) {
                    binding.or(own)?
                } else {
                    own?
                };
                (text(at).to_string(), at)
            }
        };
        let row = if at == node {
            declaration_row(node)
        } else {
            at.start_position().row
        };
        (!name.is_empty()).then_some((name, row))
    }

    fn push_children<'tree>(
        &self,
        cursor: &mut TreeCursor<'tree>,
        step: Step<'tree>,
        inner: Step<'tree>,
        pending: &mut Vec<Step<'tree>>,
    ) {
        let parent = step.node;
        cursor.reset(parent);
        if !cursor.goto_first_child() {
            return;
        }
        let kind = parent.kind();
        let nests = self.kinds.structural.contains(&kind) && !step.role.follows_else();
        // Go assigns lists: the names on the left go to the values in the same order.
        let targets = match (kind, step.binding) {
            ("expression_list", Some(binding)) => assigned_names(binding),
            _ => Vec::new(),
        };
        let mut position = 0;
        let mut docstring_possible = step.role == Role::DocumentedBody;
        loop {
            let node = cursor.node();
            let field = cursor.field_name();
            let is_value = node.is_named() && !COMMENTS.contains(&node.kind());

            let role = if docstring_possible && is_value && is_string_statement(node) {
                Role::Docstring
            } else {
                self.child_role(parent, node, field)
            };
            docstring_possible &= !is_value;

            let binding = match kind {
                "expression_list" => targets.get(position).copied(),
                "literal_element" | "accessor_list" => step.binding,
                _ => binding_from(parent, field),
            };
            position += usize::from(is_value);

            let nested = nests && !field.is_some_and(|name| HEADER_FIELDS.contains(&name));
            pending.push(Step {
                node,
                role,
                level: inner.level + u32::from(nested),
                binding,
                ..inner
            });
            if !cursor.goto_next_sibling() {
                return;
            }
        }
    }

    /// The role that `node` has as the child of `parent` in `field`, docstrings apart.
    fn child_role(&self, parent: Node, node: Node, field: Option<&str>) -> Role {
        let kind = parent.kind();
        if matches!(kind, "function_definition" | "class_definition") && field == Some("body") {
            Role::DocumentedBody
        } else if matches!(kind, "if_statement" | "if_expression")
            && field == Some("alternative")
            && matches!(self.dialect, Dialect::CSharp | Dialect::Go)
        {
            Role::ElseBranch
        } else if kind == "else_clause" && matches!(node.kind(), "if_statement" | "if_expression") {
            Role::ElseIf
        } else {
            Role::Plain
        }
    }

    fn into_measure(mut self) -> Measure {
        // inner functions come later, so each one is complete when it joins its outer one
        for index in (0..self.functions.len()).rev() {
            let Some(function) = self.functions.get(index) else {
                continue;
            };
            let (score, outer) = (function.score, function.outer);
            if let Some(outer) = outer.and_then(|outer| self.functions.get_mut(outer)) {
                outer.score.add(score);
            }
        }
        let rows_before = |row: usize| self.code_rows.partition_point(|&code| code < row);
        Measure {
            code_lines: saturate(self.code_rows.len()),
            longest: largest(&self.functions, |function| {
                saturate(rows_before(function.last_row + 1) - rows_before(function.first_row))
            }),
            most_complex: largest(&self.functions, |function| {
                u32::try_from(function.score.value_from(function.base_level)).unwrap_or(u32::MAX)
            }),
        }
    }
}

/// The first of the functions with the highest value.
fn largest(functions: &[Function], value: impl Fn(&Function) -> u32) -> Option<FunctionMetric> {
    functions
        .iter()
        .map(|function| (function, value(function)))
        .rev()
        .max_by_key(|&(_, value)| value)
        .map(|(function, value)| FunctionMetric {
            name: function.name.clone(),
            line: saturate(function.name_row + 1),
            value,
        })
}

fn saturate(count: usize) -> u32 {
    u32::try_from(count).unwrap_or(u32::MAX)
}

/// First and last 0-based row of the node.
fn rows(node: Node) -> (usize, usize) {
    let (start, end) = (node.start_position(), node.end_position());
    // a node that ends with a newline does not reach into the next row
    let last = if end.column == 0 && end.row > start.row {
        end.row - 1
    } else {
        end.row
    };
    (start.row, last)
}

/// First row of a declaration without its attributes, which only C# puts inside the node.
fn declaration_row(node: Node) -> usize {
    let mut cursor = node.walk();
    node.children(&mut cursor)
        .find(|child| child.kind() != "attribute_list" && !COMMENTS.contains(&child.kind()))
        .unwrap_or(node)
        .start_position()
        .row
}

/// Interface and abstract members have no body; C# properties count when they are `=> value`.
fn has_body(node: Node) -> bool {
    match node.kind() {
        "property_declaration" | "indexer_declaration" => node
            .child_by_field_name("value")
            .is_some_and(|value| value.kind() == "arrow_expression_clause"),
        _ => node.child_by_field_name("body").is_some(),
    }
}

fn boolean_operator(node: Node) -> Option<&'static str> {
    match node.kind() {
        // Rust `if let .. && ..`
        "let_chain" => Some("&&"),
        "binary_expression" | "boolean_operator" => {
            let operator = node.child_by_field_name("operator")?.kind();
            matches!(operator, "&&" | "||" | "and" | "or").then_some(operator)
        }
        _ => None,
    }
}

/// The node that names what `parent` holds in `field`.
fn binding_from<'tree>(parent: Node<'tree>, field: Option<&str>) -> Option<Node<'tree>> {
    let name_field = match parent.kind() {
        // C# gives the value of a declarator no field
        "variable_declarator" if field != Some("name") => "name",
        "public_field_definition" | "const_item" | "static_item" if field == Some("value") => {
            "name"
        }
        "property_declaration" if field != Some("name") => "name",
        "event_declaration" => "name",
        "field_definition" if field == Some("value") => "property",
        "field_initializer" if field == Some("value") => "field",
        "pair" | "keyed_element" if field == Some("value") => "key",
        "let_declaration" if field == Some("value") => "pattern",
        "assignment"
        | "assignment_expression"
        | "short_var_declaration"
        | "assignment_statement"
            if field == Some("right") =>
        {
            "left"
        }
        // one `var` can declare several names
        "var_spec" if field == Some("value") => return Some(parent),
        _ => return None,
    };
    parent.child_by_field_name(name_field)
}

fn assigned_names(binding: Node) -> Vec<Node> {
    let mut cursor = binding.walk();
    match binding.kind() {
        "var_spec" => binding
            .children_by_field_name("name", &mut cursor)
            .filter(Node::is_named)
            .collect(),
        "expression_list" => binding.named_children(&mut cursor).collect(),
        _ => vec![binding],
    }
}

fn is_string_statement(node: Node) -> bool {
    node.kind() == "expression_statement"
        && node.named_child_count() == 1
        && node
            .named_child(0)
            .is_some_and(|child| matches!(child.kind(), "string" | "concatenated_string"))
}
