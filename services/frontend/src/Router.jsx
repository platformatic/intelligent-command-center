import React from 'react'
import { createHashRouter } from 'react-router-dom'
import CustomError from './components/errors/RouteError'
import { wattLoader } from './loaders'
import PrivateRouteContainer from './layout/PrivateRouteContainer'
import HomeContainer from './layout/HomeContainer'
import AllWatts from './components/applications/all/AllWatts'
import RecommendationsHistory from './components/recommendations/RecommendationHistory'
import Settings from './components/settings/Settings'
import SuperAdminRoute from './layout/SuperAdminRoute'
import Profile from './components/profile/Profile'

import { getApiDeploymentsHistory, getApplicationsRaw, getApiPod, getKubernetesResources, enrichDeploymentsWithVersions } from './api'
import { getPodSignals } from './api/autoscaler'
import { getProfilingStates, getLivePods } from './api/flamegraphs'
import callApi from './api/common'

import DeploymentHistory from '~/components/application/deployment_history/DeploymentHistory'
import VersionManager from '~/components/application/versions/VersionManager'
import AppDetails from '~/components/application/detail/AppDetails'
import WattContainer from '~/layout/WattContainer'
import AutoscalerPodDetailContainer from '~/layout/AutoscalerPodDetailContainer'

// Import Root Pages
import Taxonomy from './components/taxonomy/Taxonomy'
import Caching from './components/caching/Caching'
import AllDeployments from './components/deployments/AllDeployments'
import Services from './components/application/services/Services'
import ErrorPage from './pages/ErrorPage'

// Import App Details Pages
import WattWorkflows from './components/workflows/WattWorkflows'
import ScheduledJobs from './components/scheduled-jobs/ScheduledJobs'
import WattDurableObjects from './components/durable-objects/WattDurableObjects'
import NamespaceDetail from './components/durable-objects/NamespaceDetail'
import PodDetail from './components/durable-objects/PodDetail'
import ScheduledJobDetail from './components/scheduled-jobs/ScheduledJobDetail'
import Autoscaler from './components/application/autoscaler/Autoscaler'
import ApplicationSettings from './components/application/settings/Settings'
import NotFound from './pages/NotFound'
import ServiceDetails from './components/application/services/ServiceDetails'
import Flamegraphs, { PAGE_SIZE as FLAMEGRAPHS_PAGE_SIZE } from './components/application/flamegraphs/Flamegraphs'

// Import Autoscaler Pod Detail Pages
import PodOverview from './components/pods/detail/PodOverview'
import PodServicesCharts from './components/pods/detail/PodServicesCharts'
import FlamegraphDetail from './components/application/flamegraphs/FlamegraphDetail'
import PodSignalsHistory from './components/application/autoscaler/PodSignalsHistory'

// Import Flamegraph utils
import { fetchProfile } from 'react-pprof'
import { convertThreadsToArray } from './components/metrics/utils'

// The v2 autoscaler's page is not in the open-source build (oss/filter-commercial-features.js
// removes its folder): found by a glob, so without it there is no route and nothing to import
const autoscalerV2Modules = import.meta.glob(
  './components/application/autoscaler/v2/AutoscalerV2.jsx',
  { eager: true }
)
const AutoscalerV2 = Object.values(autoscalerV2Modules)[0]?.default ?? null
export function getRouter () {
  // TODO: check if this is needed
  // import useErrorBoundary from 'use-error-boundary'
  // const {
  //   ErrorBoundary,
  //   error
  // } = useErrorBoundary({
  //   onDidCatch: (error) => {
  //     setShowErrorComponent(true)
  //     console.error(error)
  //   }
  // })

  // const routesObject = createRoutesFromElements(
  //   <>
  //     <Route
  //       path={PREVIEWS_DETAIL_PATH}
  //       element={
  //         <PrivateRouteContainer>
  //           <HomeContainer>
  //             <DetailPreview
  //               ref={previewDetailRef}
  //               key={PAGE_PREVIEWS}
  //             />
  //           </HomeContainer>
  //         </PrivateRouteContainer>
  //           }
  //     />
  //     {/* Application Container Routes */}
  //     {/* Autoscaler Pod Detail Container Routes */}

  //     {/* Error and Not Found Routes */}
  //     <Route
  //       path={APPLICATION_DETAIL_SERVICE_DETAIL_PATH}
  //       element={
  //         <PrivateRouteContainer>
  //           <WattContainer>
  //             <ServiceDetails
  //               key={APPLICATION_DETAIL_SERVICE_DETAIL_PATH}
  //             />
  //           </WattContainer>
  //         </PrivateRouteContainer>
  //           }
  //     />
  //   </>
  // )
  // const router = createHashRouter(routesObject)
  const router = createHashRouter([
    {
      id: 'errorpage',
      path: '/errorpage',
      element: <ErrorPage />
    },
    {
      id: 'notfound',
      path: '/notfound',
      element: <NotFound />
    },
    {
      errorElement: <CustomError />,
      id: 'root',
      element: (
        <PrivateRouteContainer>
          <HomeContainer />
        </PrivateRouteContainer>
      ),
      children: [
        {
          path: '/',
          id: 'allWatts',
          element: <AllWatts />
        },
        {
          id: 'recommendationsHistory',
          path: '/recommendations-history',
          element: <RecommendationsHistory />
        },
        {
          id: 'settings',
          path: '/settings',
          element: <SuperAdminRoute><Settings /></SuperAdminRoute>
        },
        {
          path: '/profile',
          element: <Profile />
        },
        {
          id: 'taxonomy',
          path: '/taxonomy',
          element: <Taxonomy />
        },
        {
          id: 'caching',
          path: '/caching',
          element: <Caching />
        },
        {
          id: 'deployments',
          path: '/deployments',
          loader: async ({ request }) => {
            const applications = await getApplicationsRaw()
            const url = new URL(request.url)
            const page = parseInt(url.searchParams.get('page') || '0')
            const LIMIT = 10
            const response = await getApiDeploymentsHistory({
              limit: LIMIT,
              offset: page * LIMIT
            })
            const { totalCount, deployments } = response
            const enriched = await enrichDeploymentsWithVersions(deployments)
            const d = enriched.map(deployment => {
              const application = applications.find(application => application.id === deployment.applicationId)
              return { ...deployment, applicationName: application?.name ?? '' }
            })
            return { totalCount, deployments: d, applications }
          },
          element: <AllDeployments />
        }
      ]
    },

    {
      path: '/watts/:applicationId',
      errorElement: <CustomError />,
      id: 'appRoot',
      loader: wattLoader,
      element: (
        <PrivateRouteContainer>
          <WattContainer />
        </PrivateRouteContainer>
      ),
      children: [
        {
          path: '',
          id: 'watt/details',
          element: <AppDetails />
        },
        {
          path: 'deployment-history',
          id: 'watt/deploymentHistory',
          loader: async ({ request, params }) => {
            const url = new URL(request.url)
            const page = parseInt(url.searchParams.get('page') || '0')
            const LIMIT = 10
            const { totalCount, deployments } = await getApiDeploymentsHistory({
              filterDeploymentsByApplicationId: params.applicationId,
              limit: LIMIT,
              offset: page * LIMIT
            })
            const enrichedDeployments = await enrichDeploymentsWithVersions(deployments)
            return { totalCount, deployments: enrichedDeployments }
          },
          element: <DeploymentHistory />
        },
        {
          path: 'versions',
          id: 'watt/versions',
          element: <VersionManager />
        },
        {
          id: 'watt/applications',
          path: 'applications',
          loader: async ({ params }) => {
            const applicationThreads = await callApi('metrics', `apps/${params.applicationId}/threads`, 'GET')
            return { applicationThreads }
          },
          element: <Services />
        },
        {
          id: 'watt/applications/detail',
          loader: async ({ params }) => {
            const applicationThreads = await callApi('metrics', `apps/${params.applicationId}/threads?serviceId=${params.serviceId}`, 'GET')
            const output = {
              serviceId: params.serviceId,
              applicationId: params.applicationId
            }
            output.threads = convertThreadsToArray(applicationThreads, params.serviceId)

            return output
          },
          path: 'applications/:serviceId',
          element: <ServiceDetails />
        },
        {
          id: 'watt/workflows',
          path: 'workflows',
          element: <WattWorkflows />
        },
        {
          id: 'watt/scheduled-jobs',
          path: 'scheduled-jobs',
          element: <ScheduledJobs />
        },
        {
          id: 'watt/durable-objects',
          path: 'durable-objects',
          element: <WattDurableObjects />
        },
        {
          id: 'watt/durable-objects-pod',
          loader: ({ params }) => ({ podId: params.podId }),
          path: 'durable-objects/pods/:podId',
          element: <PodDetail />
        },
        {
          id: 'watt/durable-objects-namespace',
          loader: ({ params }) => ({ namespace: params.namespace }),
          path: 'durable-objects/:namespace',
          element: <NamespaceDetail />
        },
        {
          id: 'watt/scheduled-jobs-detail',
          loader: async ({ params }) => {
            const job = await callApi('cron', `jobs/${params.id}`, 'GET')
            return { jobName: job.name }
          },
          path: 'scheduled-jobs/:id',
          element: <ScheduledJobDetail />
        },
        {
          id: 'watt/autoscaler',
          loader: async ({ params }) => {
            const query = `where.applicationId.eq=${params.applicationId}`
            const signals = await callApi('scaler', `scaleEvents?${query}`, 'GET')
            const scaleConfigs = await callApi('scaler', `applicationScaleConfigs?${query}`, 'GET')

            // get metrics
            const memory = await callApi('metrics', `apps/${params.applicationId}/mem`, 'GET')
            const rps = await callApi('metrics', `kubernetes/apps/${params.applicationId}/rps`, 'GET')

            // get kubernetes resources
            const kubernetesResources = await getKubernetesResources(params.applicationId)
            return {
              signals,
              scaleConfigs,
              applicationId: params.applicationId,
              memory,
              k8s: kubernetesResources,
              rps
            }
          },
          path: 'autoscaler',
          element: <Autoscaler />
        },
        ...(AutoscalerV2 === null
          ? []
          : [{
              id: 'watt/autoscaler-v2',
              path: 'autoscaler-v2',
              element: <AutoscalerV2 />
            }]),
        {
          id: 'watt/settings',
          loader: async ({ params }) => {
            const scaleConfig = await callApi('scaler', `applications/${params.applicationId}/scale-configs`, 'GET')
            return { scaleConfig }
          },
          path: 'settings',
          element: <ApplicationSettings />
        },
        {
          id: 'watt/flamegraphs',
          loader: async ({ params }) => {
            // One entry per flamegraph; alertsCount comes from the API, so
            // no alert list is needed. Same page size as the paginator.
            const flamegraphsQuery = new URLSearchParams({
              applicationId: params.applicationId,
              limit: String(FLAMEGRAPHS_PAGE_SIZE),
              offset: '0'
            })
            const { flamegraphs, total } = await callApi('scaler', `flamegraphs?${flamegraphsQuery.toString()}`, 'GET')

            const pods = await getLivePods(params.applicationId)

            let profilingStates = { states: [], desired: [] }
            try {
              profilingStates = await getProfilingStates(params.applicationId)
            } catch (error) {
              // An ICC scaler without the profiling states API: the page
              // still renders, the pods just show an unknown state
              console.error(error)
            }

            return { flamegraphs: flamegraphs ?? [], total, pods, profilingStates }
          },
          path: 'flamegraphs',
          element: <Flamegraphs />
        },
        {
          id: 'watt/flamegraphs-detail',
          loader: async ({ params }) => {
            try {
              const flamegraph = await callApi('scaler', `flamegraphs/${params.id}`, 'GET')
              const profileUrl = `${import.meta.env.VITE_API_BASE_URL}/scaler/flamegraphs/${flamegraph.id}/download`
              const profile = await fetchProfile(profileUrl)
              return { flamegraph, profile }
            } catch (error) {
              console.error(error)
              return {
                flamegraph: {
                  id: params.id,
                  data: null
                }
              }
            }
          },
          path: 'flamegraphs/:id',
          element: <FlamegraphDetail />
        }
      ]
    },
    {
      path: '/watts/:applicationId/autoscaler/:podId',
      id: 'autoscalerPodDetailRoot',
      loader: wattLoader,
      errorElement: <CustomError />,
      element: (
        <PrivateRouteContainer>
          <AutoscalerPodDetailContainer />
        </PrivateRouteContainer>
      ),
      children: [
        {
          path: '',
          loader: async ({ params }) => {
            const podMetrics = await getApiPod(params.applicationId, params.podId)
            return {
              pod: {
                id: params.podId,
                dataValues: podMetrics
              }
            }
          },
          id: 'autoscalerPodDetail/overview',
          element: <PodOverview />
        },
        {
          path: 'signals-history',
          id: 'autoscalerPodDetail/signalsHistory',
          loader: async ({ params }) => {
            return getPodSignals(params.applicationId, params.podId)
          },
          element: <PodSignalsHistory />
        },
        {
          path: 'applications',
          loader: async ({ params }) => {
            const podMetrics = await getApiPod(params.applicationId, params.podId)
            return {
              pod: {
                id: params.podId,
                dataValues: podMetrics
              }
            }
          },
          id: 'autoscalerPodDetail/applications',
          element: <PodServicesCharts />
        }
      ]
    }

  ])
  return router
}
