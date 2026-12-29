import { en } from '@/locale/lang-en'
import { type Metadata } from 'next'
import { FC } from 'react'
import { AdminTokensClient } from './client'

export const metadata: Metadata = {
  title: en.token_manage,
}

const AdminTokensPage: FC = () => <AdminTokensClient />
export default AdminTokensPage
