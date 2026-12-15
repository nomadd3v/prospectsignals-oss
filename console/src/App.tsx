import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type { UniverseRow } from './lib/universe'
import { fetchUniverse } from './lib/universe'
import { DatasetHeader } from './components/DatasetHeader'
import { StageRail, type Stage } from './components/StageRail'
import { DataTable } from './components/DataTable'
import { DetailDrawer } from './components/DetailDrawer'
import { CalibrateStage } from './components/CalibrateStage'
import { CurateStage } from './components/CurateStage'

export default function App() {
  const [rows, setRows] = useState<UniverseRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [stage, setStage] = useState<Stage>('DATA')
  const [selected, setSelected] = useState<UniverseRow | null>(null)

  useEffect(() => {
    fetchUniverse()
      .then(setRows)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
  }, [])

  if (error) return <Centered>⚠ {error}</Centered>
  if (!rows) return <Centered>loading universe…</Centered>

  return (
    <div style={{ minHeight: '100%', display: 'flex', flexDirection: 'column' }}>
      <DatasetHeader rows={rows} />
      <StageRail stage={stage} onStage={setStage} />
      <main style={{ flex: 1 }}>
        {stage === 'DATA' && <DataTable rows={rows} onSelect={setSelected} />}
        {stage === 'CALIBRATE' && <CalibrateStage rows={rows} />}
        {stage === 'CURATE' && <CurateStage rows={rows} />}
      </main>
      <DetailDrawer row={selected} onClose={() => setSelected(null)} />
    </div>
  )
}

function Centered({ children }: { children: ReactNode }) {
  return (
    <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--color-muted)', fontSize: 14 }}>
      {children}
    </div>
  )
}
