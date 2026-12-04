Before editing, read and follow skill: ts-design-document. Get user approval for every change in meaning.

# Different scoring models

## Why one scoring model is not enough

- Suppose the expected price is €100 and the program returns €120. Did it return a price? Yes. Did it return the right price? No. How far off was it? €20. These are three different questions about the same output.
- The library uses the labels `TP`, `TN`, `FP`, and `FN` to calculate precision and recall. Those metrics help answer a yes/no question. They do not tell us how often a price is exactly right or how large the errors are.
- A label also serves a different purpose: it explains what happened. Today, if a suite labels a result `timeout`, that result no longer counts toward precision or recall. But if an answer was required, the suite may need to count the missing answer as a miss and explain that it timed out.
- The goal is to let the suite choose what to measure. A result can carry a label without that label deciding its score.

## Three ways to score a result

These are the usual scoring rules. A suite can set a different rule for a specific label.

- **Yes/no detection — did the program find what it was supposed to find?** Compare expected presence with actual presence. A price was required and one was returned: a true positive. A price was required and none was returned: a false negative. The report shows the four confusion counts, precision, and recall. For a presence check, €120 and €100 both count as “a price was returned.”
- **Exact match — did the program return the right answer?** Count each answer as correct or incorrect. If €100 was expected, €120 is one incorrect answer. The report shows how many answers were correct out of how many were scored, for example “8 of 10 correct (80%).”
- **Numeric error — how far was the answer from the expected value?** Measure the absolute difference. If €100 was expected, €120 is off by €20 and €99 is off by €1. The report shows the mean absolute error in the original unit. A missing prediction has no numeric difference; the report shows how many results contributed to the mean and how many had no measurement.
- **A missing numeric measurement is a separate case.** If the expected price is €100 and the program returns no price, we *know* the answer. Detection counts a miss. Numeric scoring reports a missing measurement because there’s no number to subtract from €100. Neither needs a special label.

## Scoring API

- Every suite declares `scoring`. A single scorer applies to every evaluation key. `Score.byKey` lets a suite declare a different scorer for each key. The library provides no default.
- **Keep keys.** One test input can produce several results. For an invoice, `evaluate` can return one result keyed `subtotal` and another keyed `total`. The key identifies each result across runs. Tags like `scanned` describe the input and apply to both results. Both keys can use the same scorer.
- In `Score.byKey`, an evaluation key without a configured scorer is an error. A case does not have to produce every configured key.
- `Score.detection({resultIsPositive, expectedIsPositive})` asks the same yes/no question of the observed and expected values. The suite defines what positive means. For price presence, zero euros is a present price.
- `Score.exactMatch({equals})` uses the suite’s equality rule to record `correct` or `incorrect`.
- `Score.numericError({resultNumber, expectedNumber, unit})` measures the absolute difference in the chosen unit. By default, a missing number has no measurement and contributes nothing to the mean. The report shows how many results were measured and how many had no measurement. With no measurements, the mean absolute error is undefined.
- `evaluate` returns the key, observed value, expected value, and optional label. It does not choose the score. Without `evaluate`, the suite’s scorer compares the program output with the expected value under the key `result`.
- Each result records its scoring model and score. Saved reports use that recorded score. If a key changes models between runs, a comparison shows both scores without calculating a difference between unlike metrics.
- Reports show model-specific metrics by evaluation key. Result counts, case counts, timing, and label counts do not depend on the scoring model.

## Custom labels

- `evaluate` can attach one label to a result, such as `timeout`. No setup is needed. Reports can count and filter that label. Without a scoring rule for it, the label does not affect the score.
- A scorer can use `onLabel` to give a label a scoring rule. A matching rule supplies the score for that result in place of the usual calculation. The rule can return a fixed outcome or use the observed and expected values to decide.
- The rule belongs to the scorer. For example, an exact-match scorer can count `timeout` as `incorrect`, a detection scorer can count it as `FN`, and a numeric scorer can use `onLabel: {timeout: {penalty: 20}}` to assign a €20 cost.
- Numeric reports distinguish a measured error from an assigned penalty. One €8 error and one €20 penalty give an **average cost of €14**. The report does not call that €14 a mean absolute error, because the €20 was assigned rather than measured.
- `displayConfig.labels` controls presentation. A `negative` valence means fewer results with that label is better. Changing valence changes how the report displays a count, never how the scorer calculates it.
- Label counts are per result. If one timed-out request produces two results labeled `timeout`, the report counts two labeled results, not two failed requests.
- To label a known failure, the program returns an output that `evaluate` can recognize. An unhandled program failure still fails the run.
- There is no built-in “answer unknown” rule. A suite can use `needs-review` to find results without automatically excluding them from a score.
