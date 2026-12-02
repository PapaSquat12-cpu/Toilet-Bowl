"""Research-only MIP policy primitives. NOT wired to an official report.

Inputs must be validated upstream as of a common cutoff.  Future games/minutes
and fantasy points are hypothetical *without the explicitly modelled injury*.
Injury losses affect qualification only: scoring scenarios do not change.
This module does not estimate participation, future efficiency, injury windows,
contracts, rookie status, schedules, or probability calibration.
"""
from dataclasses import dataclass
import math
import numpy as np

MIN_GAMES = 58
MIN_MINUTES = 2000.0
DISPLAY_CUTOFF = .05


def qualifies(games, minutes):
    """Games OR minutes, inclusive; vectorised over numpy inputs."""
    g, m = np.asarray(games, dtype=float), np.asarray(minutes, dtype=float)
    if not np.isfinite(g).all() or not np.isfinite(m).all() or (g < 0).any() or (m < 0).any():
        raise ValueError('games and minutes must be finite and nonnegative')
    # Fractional expected games are permitted in pace projections; actual and
    # scenario game counts are validated by their respective callers.
    return (g >= MIN_GAMES) | (m >= MIN_MINUTES)


def composite(current_points, current_games, current_minutes, prior_points, prior_games, prior_minutes):
    """Observed/simulated composite; None when either gain is nonpositive."""
    vals = [current_points, current_games, current_minutes, prior_points, prior_games, prior_minutes]
    if not all(math.isfinite(float(x)) for x in vals): raise ValueError('nonfinite score input')
    if min(current_games, current_minutes, prior_games, prior_minutes) <= 0: return None
    d36 = 36*current_points/current_minutes - 36*prior_points/prior_minutes
    dpg = current_points/current_games - prior_points/prior_games
    return math.sqrt(d36*dpg) if d36 > 0 and dpg > 0 else None


@dataclass(frozen=True)
class Player:
    player_id: str
    name: str
    prior_games: int
    prior_minutes: float
    prior_points: float
    games: int
    minutes: float
    points: float
    rookie: bool
    two_way: bool
    def __post_init__(self):
        if not self.player_id or not self.name: raise ValueError('identity required')
        if type(self.rookie) is not bool or type(self.two_way) is not bool:
            raise ValueError('verified rookie and contract status required')
        for g in (self.prior_games, self.games):
            if type(g) is not int or g < 0: raise ValueError('actual game counts must be nonnegative integers')
        for v in (self.prior_minutes, self.minutes, self.prior_points, self.points):
            if not math.isfinite(float(v)): raise ValueError('statistics must be finite')
        if self.prior_minutes < 0 or self.minutes < 0: raise ValueError('negative minutes')
        if (self.prior_games == 0) != (self.prior_minutes == 0): raise ValueError('inconsistent prior games and minutes')
        if (self.games == 0) != (self.minutes == 0): raise ValueError('inconsistent current games and minutes')
        if self.games == 0 and self.points != 0: raise ValueError('points with zero games')

    @property
    def eligible_for_pool(self):
        return not self.rookie and not self.two_way and bool(qualifies(self.prior_games, self.prior_minutes))


def projected_pace(player, remaining_team_games, expected_future_games, expected_future_minutes):
    """Return pace using caller-supplied future projections and current-team schedule.

    Fractional expected games are permitted; no assumed 82-game player cap. This
    does not define how future expected games/minutes should be estimated, nor
    whether/how current injuries should change a display-pace projection.
    """
    if type(remaining_team_games) is not int or remaining_team_games < 0: raise ValueError('remaining team games required')
    g, m = float(expected_future_games), float(expected_future_minutes)
    if not math.isfinite(g) or not math.isfinite(m) or g < 0 or m < 0 or g > remaining_team_games:
        raise ValueError('invalid expected opportunities')
    if g == 0 and m != 0: raise ValueError('future minutes without games')
    end_games = player.games + g; end_minutes = player.minutes + m
    return {'projected_games': end_games, 'projected_minutes': end_minutes,
            'on_pace': bool(qualifies(end_games, end_minutes))}


def participation_pace(player, past_team_opportunities, remaining_team_games):
    """Project by observed participation across eligible teams, then current MPG.

    Caller must reconstruct and validate past regular-season team opportunities
    during the player's roster/eligibility periods, including trade timing;
    the new team's games before the player joined are not opportunities. Future
    count is the new team's remaining regular-season games, verified upstream.
    No separate injury multiplier is applied here. This is a descriptive pace,
    not a full future availability forecast. A player with no recorded games has
    no observed minutes/game and is not assigned an invented display pace.
    """
    if type(past_team_opportunities) is not int or past_team_opportunities <= 0:
        raise ValueError('verified positive historical opportunities required')
    if type(remaining_team_games) is not int or remaining_team_games < 0:
        raise ValueError('verified remaining team games required')
    if player.games > past_team_opportunities:
        raise ValueError('played more games than documented opportunities')
    if player.games == 0:
        raise ValueError('no observed minutes per game; pace is unknown')
    participation = player.games / past_team_opportunities
    avg_minutes = player.minutes / player.games
    expected_games = participation * remaining_team_games
    result = projected_pace(player, remaining_team_games, expected_games, expected_games * avg_minutes)
    return dict(result, participation_rate=participation, current_minutes_per_game=avg_minutes,
                past_team_opportunities=past_team_opportunities, remaining_team_games=remaining_team_games)


def simulate(players, future_games, future_minutes, future_points, injury_lost_games, injury_lost_minutes):
    """Compute research-only winners from caller-supplied (player, scenario) arrays.

    Players must already be the verified, complete eligible candidate universe.
    Each column is a jointly drawn scenario. The common ordering is stable for
    tie-breaking (first player wins an exact tie); callers should document it.
    No-winner draws are kept separate and chances are NOT renormalized.
    """
    if not players: raise ValueError('empty pool')
    if len({p.player_id for p in players}) != len(players): raise ValueError('duplicate player')
    if not all(p.eligible_for_pool for p in players): raise ValueError('ineligible player supplied to MIP pool')
    arrays = [np.asarray(x, dtype=float) for x in (future_games, future_minutes, future_points, injury_lost_games, injury_lost_minutes)]
    shape = arrays[0].shape
    if len(shape) != 2 or shape[0] != len(players) or shape[1] == 0 or any(a.shape != shape for a in arrays):
        raise ValueError('all inputs must have matching player x scenario shape')
    if any(not np.isfinite(a).all() for a in arrays): raise ValueError('nonfinite scenario')
    fg, fm, fp, lg, lm = arrays
    if any((a < 0).any() for a in (fg, fm, lg, lm)): raise ValueError('negative games/minutes')
    if (fg != np.floor(fg)).any() or (lg != np.floor(lg)).any(): raise ValueError('scenario game counts must be integers')
    if (lg > fg).any() or (lm > fm).any(): raise ValueError('injury loss exceeds healthy future')
    if ((fg == 0) & ((fm != 0) | (fp != 0))).any(): raise ValueError('future production without games')
    if ((lg == 0) & (lm != 0)).any(): raise ValueError('lost minutes without a lost game')
    gp = np.array([p.games for p in players])[:, None]
    mins = np.array([p.minutes for p in players])[:, None]
    pts = np.array([p.points for p in players])[:, None]
    pg = np.array([p.prior_games for p in players])[:, None]
    pm = np.array([p.prior_minutes for p in players])[:, None]
    pp = np.array([p.prior_points for p in players])[:, None]
    # Qualification uses injury-adjusted counts; both rate calculations are
    # deliberately based on the identical no-injury scoring scenario.
    q = qualifies(gp + fg - lg, mins + fm - lm)
    total_g = gp + fg; total_m = mins + fm; total_p = pts + fp
    d36 = np.divide(36*total_p, total_m, out=np.full(shape, np.nan), where=total_m > 0) - 36*pp/pm
    dpg = np.divide(total_p, total_g, out=np.full(shape, np.nan), where=total_g > 0) - pp/pg
    valid = q & (d36 > 0) & (dpg > 0) & np.isfinite(d36) & np.isfinite(dpg)
    scores = np.where(valid, np.sqrt(np.maximum(d36, 0)*np.maximum(dpg, 0)), -np.inf)
    raw_winner = np.argmax(scores, axis=0)
    any_winner = np.isfinite(scores).any(axis=0)
    winner = np.where(any_winner, raw_winner, -1)
    counts = np.bincount(winner[any_winner], minlength=len(players))
    return {'chance': {p.player_id: float(counts[i]/shape[1]) for i, p in enumerate(players)},
            'no_winner_chance': float((~any_winner).mean()), 'winner': winner,
            'qualified': q, 'gain36': d36, 'gainpg': dpg}


def display(player, on_pace, chance):
    if type(on_pace) is not bool: raise ValueError('verified boolean pace required')
    if not math.isfinite(float(chance)) or not 0 <= chance <= 1: raise ValueError('invalid probability')
    return player.eligible_for_pool and on_pace and chance > DISPLAY_CUTOFF
