import { mark } from 'retake-studio'
import { useEffect } from 'react'
import '@fontsource-variable/geist'
import './title.css'

export default function Title() {
  useEffect(() => {
    mark('title')
  }, [])
  return (
    <div className="ti-stage">
      <h1 className="ti-line">Dinner’s on three of you</h1>
      <p className="ti-line">Split it before the coats are on.</p>
    </div>
  )
}
