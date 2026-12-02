import {
  Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';

interface WeekStartCount {
  week: string;
  starts: number;
}

export default function RunStartsChart({ data }: { data: WeekStartCount[] }) {
  return (
    <figure className="dashboard-chart">
      <figcaption className="sr-only">Run starts per week over the last eight weeks</figcaption>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart accessibilityLayer data={data} margin={{ top: 12, right: 10, bottom: 0, left: -18 }}>
          <defs>
            <linearGradient id="studioRunStarts" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.25} />
              <stop offset="100%" stopColor="var(--accent)" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 5" />
          <XAxis dataKey="week" axisLine={false} tickLine={false} tickMargin={10}
            tick={{ fill: 'var(--text-muted)', fontSize: 11 }} />
          <YAxis allowDecimals={false} width={32} axisLine={false} tickLine={false}
            tick={{ fill: 'var(--text-muted)', fontSize: 11 }} />
          <Tooltip
            cursor={{ stroke: 'var(--border-strong)', strokeDasharray: '3 3' }}
            contentStyle={{
              background: 'var(--surface-elevated)', borderColor: 'var(--border)',
              borderRadius: 'var(--radius)', color: 'var(--text-primary)', boxShadow: 'var(--shadow-2)',
            }}
            formatter={(value) => [value, 'Run starts']}
          />
          <Area type="monotone" dataKey="starts" name="Run starts"
            stroke="var(--accent)" strokeWidth={2.5} fill="url(#studioRunStarts)" />
        </AreaChart>
      </ResponsiveContainer>
    </figure>
  );
}
