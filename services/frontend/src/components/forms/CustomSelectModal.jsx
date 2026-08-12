import React, { useState } from 'react'
import TextField from './TextField'

export default function CustomSelectModal ({ onSubmit, onCancel }) {
  const [inputValue, setInputValue] = useState('')

  const handleSubmit = () => {
    if (inputValue.trim()) {
      onSubmit(inputValue)
      setInputValue('')
    }
  }

  return (
    <div className='space-y-4'>
      <h3 className='text-white font-semibold'>Enter Custom Value</h3>
      <TextField
        placeholder='Enter custom option...'
        value={inputValue}
        onChange={(e) => setInputValue(e.target.value)}
      />
      <div className='flex gap-2'>
        <button
          onClick={handleSubmit}
          className='flex-1 px-4 py-2 bg-white text-[#00050B] rounded hover:bg-gray-200 transition-colors text-sm font-medium'
        >
          Submit
        </button>
        <button
          onClick={onCancel}
          className='flex-1 px-4 py-2 bg-gray-700 text-white rounded hover:bg-gray-600 transition-colors text-sm font-medium'
        >
          Cancel
        </button>
      </div>
    </div>
  )
}
