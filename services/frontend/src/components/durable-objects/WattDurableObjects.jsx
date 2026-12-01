import React from 'react'
import { useRouteLoaderData } from 'react-router-dom'
import DurableObjects from './DurableObjects'

export default function WattDurableObjects () {
  const { application } = useRouteLoaderData('appRoot')
  return <DurableObjects applicationId={application?.id} services={application?.state?.services} />
}
