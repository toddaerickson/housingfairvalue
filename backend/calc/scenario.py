"""Score hypothetical inputs against the observed historical benchmark."""

from dataclasses import dataclass

import numpy as np
import pandas as pd

from .affordability import piti
from .composite import DEFAULT_BASELINE_START, Weights, compute_lenses
from .ratios import OER_BASE_MONTHLY_RENT, OER_BASE_YEAR


@dataclass(frozen=True)
class ScenarioBaseline:
    means: np.ndarray
    stds: np.ndarray
    annual_rent_per_index_point: float

    @classmethod
    def from_history(cls, monthly: pd.DataFrame):
        lenses = compute_lenses(monthly)
        baseline = lenses.loc[lenses.index >= DEFAULT_BASELINE_START]
        oer = monthly["oer_index"].dropna()
        anchor = oer.loc[oer.index.year == OER_BASE_YEAR].mean()
        return cls(
            baseline.mean().to_numpy(),
            baseline.std(ddof=1).to_numpy(),
            12 * OER_BASE_MONTHLY_RENT / anchor,
        )

    def score(self, price, income, rate, oer):
        weights = Weights()
        affordability = (piti(price, rate) * 12 / income - self.means[0]) / self.stds[0]
        price_income = (price / income - self.means[1]) / self.stds[1]
        price_rent = (price / (oer * self.annual_rent_per_index_point) - self.means[2]) / self.stds[2]
        return (
            weights.affordability * affordability
            + weights.price_income * price_income
            + weights.price_rent * price_rent
        )


def project(price, income, oer, price_growth, income_growth, years):
    """Compound nominal levels, assuming rent grows with household income."""
    price_factor = (1 + price_growth / 100) ** years
    income_factor = (1 + income_growth / 100) ** years
    return price * price_factor, income * income_factor, oer * income_factor
