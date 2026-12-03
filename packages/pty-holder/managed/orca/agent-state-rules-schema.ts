type Atom = { regex: string; ignoreCase?: boolean } | { contains: string }
export type TextTest = Atom | { all?: Atom[]; any?: Atom[]; none?: Atom[] }
export type ScreenCondition = { rows?: (TextTest | { optional: TextTest })[]; noneAbove?: TextTest; endsWithinBottom?: number }
