import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Trophy, Medal, Award, TrendingUp, TrendingDown } from "lucide-react";
import { KRAV_ANTALL_AKSJER, LeaderboardEntry, StockQuote } from "@/hooks/useCompetition";
import ParticipantPortfolioDialog from "./ParticipantPortfolioDialog";

interface LeaderboardTableProps {
  entries: LeaderboardEntry[];
  currentParticipantId?: string;
  periodLabel: string;
  quotes: Record<string, StockQuote>;
  /** Tallene er ikke hentet ennå: vis plassholdere, ikke «ingen deltakere». */
  laster?: boolean;
  /** Tavla som radene på forsiden glir over i ved overgangen (bare én om gangen). */
  overgangsmaal?: boolean;
}

const LeaderboardTable = ({ entries, currentParticipantId, periodLabel, quotes, laster, overgangsmaal }: LeaderboardTableProps) => {
  const [selectedParticipant, setSelectedParticipant] = useState<{ id: string; name: string } | null>(null);

  // Bare de som oppfyller diversifiseringskravet rangeres.
  const rangerte = entries.filter((e) => e.kvalifisert);

  // Din egen rad hvis du er utenfor topp 10 - vises som egen rad nederst
  const ownEntryOutsideTop10 = currentParticipantId
    ? rangerte.find(e => e.participant_id === currentParticipantId && e.rank > 10)
    : undefined;

  const vt = (klasse: string) => (overgangsmaal ? klasse : "");

  const getRankIcon = (rank: number) => {
    switch (rank) {
      case 1:
        return <Trophy className="w-5 h-5 text-primary" />;
      case 2:
        return <Medal className="w-5 h-5 text-muted-foreground" />;
      case 3:
        return <Award className="w-5 h-5 text-accent-foreground" />;
      default:
        return <span className="text-muted-foreground font-medium">{rank}</span>;
    }
  };

  if (laster && entries.length === 0) {
    return (
      <Card aria-busy="true">
        <CardHeader>
          <CardTitle className="font-serif font-normal flex items-center gap-2">
            <Trophy className="w-5 h-5" />
            Top 10 {periodLabel}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="divide-y divide-border animate-pulse" aria-hidden="true">
            {Array.from({ length: 6 }, (_, i) => (
              <li key={i} className="flex items-center gap-4 py-4">
                <span className="h-4 w-6 rounded bg-muted" />
                <span className="h-4 flex-1 max-w-[220px] rounded bg-muted" />
                <span className="h-4 w-16 rounded bg-muted ml-auto" />
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    );
  }

  if (entries.length === 0) {
    return (
      <Card>
        <CardContent className="py-12 text-center">
          <Trophy className="w-12 h-12 mx-auto text-muted-foreground/50 mb-4" />
          <p className="text-muted-foreground">
            Ingen deltakere ennå. Bli den første til å melde deg på!
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <>
      <Card className={vt("vt-tavle")}>
        <CardHeader>
          <CardTitle className="font-serif font-normal flex items-center gap-2">
            <Trophy className="w-5 h-5" />
            Top 10 {periodLabel}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {/* Mobil: kompakte rader - navn og avkastning i front, verdi
              som underlinje. Tabellen under er skjult på små skjermer. */}
          <ul className="md:hidden divide-y divide-border">
            {rangerte.slice(0, 10).map((entry) => (
              <li key={entry.participant_id} className={entry.rank <= 10 ? vt(`vt-rad-${entry.rank}`) : ""}>
                <button
                  type="button"
                  onClick={() => setSelectedParticipant({
                    id: entry.participant_id,
                    name: entry.display_name,
                  })}
                  className={`w-full flex items-center gap-3 py-3 text-left active:bg-muted/50 transition-colors ${
                    entry.participant_id === currentParticipantId ? "bg-primary/5" : ""
                  }`}
                >
                  <span className="flex items-center justify-center w-8 flex-shrink-0">
                    {getRankIcon(entry.rank)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="font-medium truncate">{entry.display_name}</span>
                      {entry.participant_id === currentParticipantId && (
                        <Badge variant="secondary" className="text-xs flex-shrink-0">Deg</Badge>
                      )}
                    </span>
                    <span className="block text-xs text-muted-foreground tabular-nums">
                      {entry.portfolio_value.toLocaleString('nb-NO', { maximumFractionDigits: 0 })} kr
                    </span>
                  </span>
                  <span className={`flex items-center gap-1 font-semibold flex-shrink-0 tabular-nums ${
                    entry.return_percentage >= 0 ? 'text-opp' : 'text-ned'
                  }`}>
                    {entry.return_percentage >= 0 ? (
                      <TrendingUp className="w-4 h-4" />
                    ) : (
                      <TrendingDown className="w-4 h-4" />
                    )}
                    {entry.return_percentage >= 0 ? '+' : ''}
                    {entry.return_percentage.toFixed(2)}%
                  </span>
                </button>
              </li>
            ))}
            {ownEntryOutsideTop10 && (
              <>
                <li className="text-center text-muted-foreground py-1" aria-hidden="true">⋯</li>
                <li>
                  <button
                    type="button"
                    onClick={() => setSelectedParticipant({
                      id: ownEntryOutsideTop10.participant_id,
                      name: ownEntryOutsideTop10.display_name,
                    })}
                    className="w-full flex items-center gap-3 py-3 text-left bg-primary/5 active:bg-muted/50 transition-colors"
                  >
                    <span className="flex items-center justify-center w-8 flex-shrink-0 text-muted-foreground font-medium">
                      {ownEntryOutsideTop10.rank}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="font-medium truncate">{ownEntryOutsideTop10.display_name}</span>
                        <Badge variant="secondary" className="text-xs flex-shrink-0">Deg</Badge>
                      </span>
                      <span className="block text-xs text-muted-foreground tabular-nums">
                        {ownEntryOutsideTop10.portfolio_value.toLocaleString('nb-NO', { maximumFractionDigits: 0 })} kr
                      </span>
                    </span>
                    <span className={`flex items-center gap-1 font-semibold flex-shrink-0 tabular-nums ${
                      ownEntryOutsideTop10.return_percentage >= 0 ? 'text-opp' : 'text-ned'
                    }`}>
                      {ownEntryOutsideTop10.return_percentage >= 0 ? (
                        <TrendingUp className="w-4 h-4" />
                      ) : (
                        <TrendingDown className="w-4 h-4" />
                      )}
                      {ownEntryOutsideTop10.return_percentage >= 0 ? '+' : ''}
                      {ownEntryOutsideTop10.return_percentage.toFixed(2)}%
                    </span>
                  </button>
                </li>
              </>
            )}
          </ul>

          <div className="hidden md:block">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-16">Plass</TableHead>
                <TableHead>Deltaker</TableHead>
                <TableHead className="text-right">Porteføljeverdi</TableHead>
                <TableHead className="text-right">Avkastning</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rangerte.slice(0, 10).map((entry) => (
                <TableRow 
                  key={entry.participant_id}
                  className={`${entry.rank <= 10 ? vt(`vt-rad-${entry.rank}`) : ""} cursor-pointer hover:bg-muted/50 transition-colors ${
                    entry.participant_id === currentParticipantId ? "bg-primary/5" : ""
                  }`}
                  onClick={() => setSelectedParticipant({ 
                    id: entry.participant_id, 
                    name: entry.display_name 
                  })}
                >
                  <TableCell>
                    <div className="flex items-center justify-center w-8 h-8">
                      {getRankIcon(entry.rank)}
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <span className="font-medium hover:underline">{entry.display_name}</span>
                      {entry.participant_id === currentParticipantId && (
                        <Badge variant="secondary" className="text-xs">Deg</Badge>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {entry.portfolio_value.toLocaleString('nb-NO', { maximumFractionDigits: 0 })} kr
                  </TableCell>
                  <TableCell className="text-right">
                    <div className={`flex items-center justify-end gap-1 font-medium ${
                      entry.return_percentage >= 0 ? 'text-opp' : 'text-ned'
                    }`}>
                      {entry.return_percentage >= 0 ? (
                        <TrendingUp className="w-4 h-4" />
                      ) : (
                        <TrendingDown className="w-4 h-4" />
                      )}
                      {entry.return_percentage >= 0 ? '+' : ''}
                      {entry.return_percentage.toFixed(2)}%
                    </div>
                  </TableCell>
                </TableRow>
              ))}
              {ownEntryOutsideTop10 && (
                <>
                  <TableRow className="hover:bg-transparent">
                    <TableCell colSpan={4} className="text-center text-muted-foreground py-1">
                      ⋯
                    </TableCell>
                  </TableRow>
                  <TableRow
                    key={ownEntryOutsideTop10.participant_id}
                    className="cursor-pointer bg-primary/5 hover:bg-muted/50 transition-colors"
                    onClick={() => setSelectedParticipant({
                      id: ownEntryOutsideTop10.participant_id,
                      name: ownEntryOutsideTop10.display_name
                    })}
                  >
                    <TableCell>
                      <div className="flex items-center justify-center w-8 h-8">
                        <span className="text-muted-foreground font-medium">{ownEntryOutsideTop10.rank}</span>
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <span className="font-medium hover:underline">{ownEntryOutsideTop10.display_name}</span>
                        <Badge variant="secondary" className="text-xs">Deg</Badge>
                      </div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {ownEntryOutsideTop10.portfolio_value.toLocaleString('nb-NO', { maximumFractionDigits: 0 })} kr
                    </TableCell>
                    <TableCell className="text-right">
                      <div className={`flex items-center justify-end gap-1 font-medium ${
                        ownEntryOutsideTop10.return_percentage >= 0 ? 'text-opp' : 'text-ned'
                      }`}>
                        {ownEntryOutsideTop10.return_percentage >= 0 ? (
                          <TrendingUp className="w-4 h-4" />
                        ) : (
                          <TrendingDown className="w-4 h-4" />
                        )}
                        {ownEntryOutsideTop10.return_percentage >= 0 ? '+' : ''}
                        {ownEntryOutsideTop10.return_percentage.toFixed(2)}%
                      </div>
                    </TableCell>
                  </TableRow>
                </>
              )}
            </TableBody>
          </Table>
          </div>

          {rangerte.length === 0 && (
            <p className="text-sm text-muted-foreground text-center py-8 max-w-md mx-auto leading-relaxed">
              Ingen deltakere er kvalifisert ennå. Du kommer på ledertavlen når
              du eier minst {KRAV_ANTALL_AKSJER} ulike aksjer.
            </p>
          )}
        </CardContent>
      </Card>

      <ParticipantPortfolioDialog
        open={!!selectedParticipant}
        onOpenChange={(open) => !open && setSelectedParticipant(null)}
        participantId={selectedParticipant?.id || ""}
        displayName={selectedParticipant?.name || ""}
        quotes={quotes}
      />
    </>
  );
};

export default LeaderboardTable;
