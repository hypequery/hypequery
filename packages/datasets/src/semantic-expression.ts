export type SemanticBinaryOperator = 'add' | 'subtract' | 'multiply' | 'divide';
export type SemanticFunctionName = 'nullIfZero' | 'coalesce' | 'round' | 'floor' | 'ceil';

/** Expression tree that formula helpers build and the SQL dialects render. */
export type SemanticExpression =
  | { kind: 'ref'; name: string }
  | { kind: 'literal'; value: string | number | boolean | null }
  | {
    kind: 'binary';
    operator: SemanticBinaryOperator;
    left: SemanticExpression;
    right: SemanticExpression;
  }
  | {
    kind: 'function';
    name: SemanticFunctionName;
    args: SemanticExpression[];
  };
